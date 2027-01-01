import {
  constants,
  createCipheriv,
  createDecipheriv,
  createSign,
  privateDecrypt,
  randomUUID,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { getEfrisMenuMappings } from '../helpers/efrisMenu.js';

export const EFRIS_TEST_URL = 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation';
const EXPECTED_TIN = '1002130363';
const EXPECTED_DEVICE_NO = '1002130363_01';
const EFRIS_VERSION = '1.1.20190601';
const KEY_CACHE_MS = 20 * 60 * 60 * 1000;
const backendDirectory = path.dirname(fileURLToPath(import.meta.url));

export class EfrisError extends Error {
  constructor(message, { statusCode = 502, code = 'EFRIS_ERROR' } = {}) {
    super(message);
    this.name = 'EfrisError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function resolveFiscalizationItems(order = {}, storedFiscalItems = null) {
  const items = [storedFiscalItems, order.efris_fiscal_items, order.items]
    .find((candidate) => Array.isArray(candidate) && candidate.length > 0);
  if (items) return items;
  if (Array.isArray(order.original_order_ids) && order.original_order_ids.length > 0) {
    throw new EfrisError(
      'This cashier payment has no payment-specific item snapshot. Reconcile the payment before retrying; source-order items cannot be safely reused.',
      { statusCode: 409, code: 'EFRIS_PAYMENT_ITEMS_MISSING' },
    );
  }
  return order.items;
}

export function eatTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kampala',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

export function buildGlobalInfo(interfaceCode, { env = process.env, now = new Date(), taxpayerId = '' } = {}) {
  const dataExchangeId = randomUUID().replaceAll('-', '').toUpperCase();
  return {
    appId: 'AP04',
    version: EFRIS_VERSION,
    dataExchangeId,
    interfaceCode,
    requestCode: 'TP',
    requestTime: eatTimestamp(now),
    responseCode: 'TA',
    tin: env.EFRIS_TIN || EXPECTED_TIN,
    deviceNo: env.EFRIS_DEVICE_NO || EXPECTED_DEVICE_NO,
    userName: env.EFRIS_USERNAME || '',
    deviceMAC: env.EFRIS_DEVICE_MAC || '',
    taxpayerID: taxpayerId || env.EFRIS_TAXPAYER_ID || '',
    brn: env.EFRIS_BRN || '',
    longitude: env.EFRIS_LONGITUDE || '32.5825',
    latitude: env.EFRIS_LATITUDE || '0.3476',
    agentType: '0',
    extendField: {
      responseDateFormat: 'dd/MM/yyyy',
      responseTimeFormat: 'dd/MM/yyyy HH:mm:ss',
      referenceNo: '',
      operatorName: 'Kurax POS',
    },
  };
}

function decodeBase64(value, label) {
  if (typeof value !== 'string' || value.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new EfrisError(`EFRIS returned invalid ${label}.`, { code: 'EFRIS_INVALID_RESPONSE' });
  }
  return Buffer.from(value, 'base64');
}

function parseJsonContent(responseData, { key = null } = {}) {
  const encoded = responseData?.content;
  if (typeof encoded !== 'string' || !encoded) {
    throw new EfrisError('EFRIS response did not contain data.content.', { code: 'EFRIS_INVALID_RESPONSE' });
  }

  let bytes = decodeBase64(encoded, 'response content');
  const description = responseData.dataDescription || {};
  if (String(description.codeType) === '1') {
    if (!key) throw new EfrisError('EFRIS returned encrypted content before key exchange.', { code: 'EFRIS_INVALID_RESPONSE' });
    const algorithm = `aes-${key.length * 8}-ecb`;
    const decipher = createDecipheriv(algorithm, key, null);
    bytes = Buffer.concat([decipher.update(bytes), decipher.final()]);
  }
  if (String(description.zipCode) === '1') {
    try {
      bytes = gunzipSync(bytes);
    } catch (error) {
      throw new EfrisError(`Could not decompress the EFRIS response: ${error.message}`, {
        code: 'EFRIS_INVALID_RESPONSE',
      });
    }
  }

  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new EfrisError('EFRIS response content was not valid JSON.', { code: 'EFRIS_INVALID_RESPONSE' });
  }
}

function assertSuccessfulResponse(response, operation, allowedCodes = []) {
  const state = response?.returnStateInfo || response?.globalInfo?.returnStateInfo;
  const code = String(state?.returnCode ?? '');
  if (code !== '00' && !allowedCodes.includes(code)) {
    const reason = state?.returnMessage || 'EFRIS did not return a success status.';
    throw new EfrisError(`${operation} failed: ${reason}${code ? ` (code ${code})` : ''}`, {
      code: 'EFRIS_REJECTED',
    });
  }
}

function validateTaxpayerSession(session, env) {
  const taxpayer = session?.taxpayer;
  const device = session?.device;
  if (!taxpayer?.id || String(taxpayer.tin || '') !== String(env.EFRIS_TIN || EXPECTED_TIN)) {
    throw new EfrisError('EFRIS T103 did not confirm the configured sandbox taxpayer.', {
      code: 'EFRIS_INVALID_SESSION',
    });
  }
  if (String(device?.deviceNo || '') !== String(env.EFRIS_DEVICE_NO || EXPECTED_DEVICE_NO)) {
    throw new EfrisError('EFRIS T103 did not confirm the configured sandbox device.', {
      code: 'EFRIS_INVALID_SESSION',
    });
  }
  return session;
}

function assertSandboxConfiguration(env) {
  if (String(env.EFRIS_ENABLED).toLowerCase() !== 'true') {
    throw new EfrisError('EFRIS integration is disabled.', { statusCode: 503, code: 'EFRIS_DISABLED' });
  }
  if (env.EFRIS_ENV !== 'test' || (env.EFRIS_BASE_URL || EFRIS_TEST_URL) !== EFRIS_TEST_URL) {
    throw new EfrisError('EFRIS is restricted to the configured URA test environment.', {
      statusCode: 503,
      code: 'EFRIS_SANDBOX_ONLY',
    });
  }
  if ((env.EFRIS_TIN || EXPECTED_TIN) !== EXPECTED_TIN
      || (env.EFRIS_DEVICE_NO || EXPECTED_DEVICE_NO) !== EXPECTED_DEVICE_NO) {
    throw new EfrisError('EFRIS test TIN/device do not match the dedicated sandbox device.', {
      statusCode: 503,
      code: 'EFRIS_SANDBOX_DEVICE_MISMATCH',
    });
  }
}

function formatAmount(amount) {
  return Number(amount).toFixed(2);
}

function roundAmount(amount) {
  return Number(formatAmount(amount));
}

export function expandComboFiscalItem(item, components) {
  const comboName = String(item?.name || item?.menu_name || item?.combo_id || item?.id || 'Combo');
  if (!Array.isArray(components) || components.length === 0) {
    throw new EfrisError(`Combo "${comboName}" has no fiscalizable menu components.`, {
      statusCode: 409,
      code: 'EFRIS_COMBO_COMPONENTS_REQUIRED',
    });
  }

  const quantity = Number(item.quantity ?? item.qty ?? 1);
  const unitPrice = Number(item.unitPrice ?? item.price ?? item.unit_price);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new EfrisError(`Combo "${comboName}" has an invalid quantity.`, {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }
  const explicitTotal = item.payableAmount ?? item.total;
  const rawTotal = explicitTotal == null || String(explicitTotal).trim() === ''
    ? unitPrice * quantity
    : Number(explicitTotal);
  if (!Number.isFinite(rawTotal) || rawTotal < 0) {
    throw new EfrisError(`Combo "${comboName}" has an invalid total.`, {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }

  const normalizedComponents = components.map((component) => {
    const menuItemId = Number(component.menu_item_id ?? component.id);
    const componentQuantity = Number(component.component_quantity ?? component.quantity);
    const componentPrice = Number(component.unit_price ?? component.price);
    if (!Number.isInteger(menuItemId) || menuItemId <= 0
      || !Number.isFinite(componentQuantity) || componentQuantity <= 0
      || !Number.isFinite(componentPrice) || componentPrice < 0
      || !String(component.name || component.menu_name || '').trim()) {
      throw new EfrisError(`Combo "${comboName}" contains an invalid menu component.`, {
        statusCode: 409,
        code: 'EFRIS_INVALID_COMBO_COMPONENT',
      });
    }
    return {
      menuItemId,
      quantity: componentQuantity,
      unitPrice: componentPrice,
      weight: componentQuantity * componentPrice,
      name: String(component.name || component.menu_name).trim(),
      category: component.category,
      station: component.station,
    };
  });
  const totalWeight = normalizedComponents.reduce((sum, component) => sum + component.weight, 0);
  if (totalWeight <= 0) {
    throw new EfrisError(`Combo "${comboName}" has no positive-priced menu components.`, {
      statusCode: 409,
      code: 'EFRIS_INVALID_COMBO_COMPONENT',
    });
  }

  const comboTotal = roundAmount(rawTotal);
  let allocatedTotal = 0;
  return normalizedComponents.map((component, index) => {
    const payableAmount = index === normalizedComponents.length - 1
      ? roundAmount(comboTotal - allocatedTotal)
      : roundAmount(comboTotal * component.weight / totalWeight);
    allocatedTotal = roundAmount(allocatedTotal + payableAmount);
    const fiscalItem = { ...item };
    delete fiscalItem.combo_id;
    delete fiscalItem.components;
    return {
      ...fiscalItem,
      type: 'menu',
      id: component.menuItemId,
      menu_item_id: component.menuItemId,
      name: component.name,
      menu_name: component.name,
      category: component.category,
      station: component.station,
      quantity: component.quantity * quantity,
      unitPrice: component.unitPrice,
      price: component.unitPrice,
      total: payableAmount,
      payableAmount,
      line_total: payableAmount,
    };
  });
}

function finitePositive(value, label, context = 'Cannot fiscalize order') {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new EfrisError(`${context}: ${label} must be a positive number.`, {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }
  return number;
}

function assertSuccessfulStockIn(content) {
  const pending = [content];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (value.returnCode != null && !['00', '0'].includes(String(value.returnCode))) {
      throw new EfrisError(
        `EFRIS T131 rejected stock-in: ${value.returnMessage || `return code ${value.returnCode}`}`,
        { code: 'EFRIS_STOCK_IN_REJECTED' },
      );
    }
    pending.push(...Object.values(value));
  }
}

function paymentMode(method) {
  const normalized = String(method || '').toLowerCase();
  if (/credit|on account/.test(normalized)) return '101';
  if (/cash/.test(normalized)) return '102';
  if (/bank|transfer/.test(normalized)) return '103';
  if (/cheque|check/.test(normalized)) return '104';
  if (/mobile|momo|mtn|airtel/.test(normalized)) return '105';
  if (/card|visa|master/.test(normalized)) return '106';
  throw new EfrisError(`Unsupported EFRIS payment method "${method || 'unknown'}".`, {
    statusCode: 400,
    code: 'EFRIS_UNSUPPORTED_PAYMENT_METHOD',
  });
}

export function buildComplimentaryPaymentItems(item, paymentMethod, paymentAmount) {
  const amount = Number(paymentAmount);
  const payableAmount = Number(item?.payableAmount ?? item?.total);
  const waivedAmount = Number(item?.complimentaryWaivedAmount || 0);
  if (!item || typeof item !== 'object' || Array.isArray(item)
    || item.complimentary !== true || !Number.isFinite(waivedAmount) || waivedAmount <= 0
    || !Number.isFinite(amount) || amount <= 0
    || !Number.isFinite(payableAmount) || payableAmount <= 0) {
    throw new EfrisError('This complimentary payment has no positive, fiscalizable balance.', {
      statusCode: 409,
      code: 'EFRIS_NO_TAXABLE_PAYMENT',
    });
  }
  if (Math.abs(payableAmount - amount) > 0.01) {
    throw new EfrisError(
      `Cannot safely fiscalize this complimentary payment: item payable ${payableAmount.toFixed(2)} does not match payment ${amount.toFixed(2)}.`,
      { statusCode: 409, code: 'EFRIS_PAYMENT_TOTAL_MISMATCH' },
    );
  }
  const quantity = Number(item.quantity || 1);
  const netUnitPrice = payableAmount / quantity;
  return [{
    ...item,
    complimentary: false,
    unitPrice: netUnitPrice,
    price: netUnitPrice,
    total: payableAmount,
    payableAmount,
    payment_method: paymentMethod,
  }];
}

function eligibleItems(orderItems, { includePaymentMode = true } = {}) {
  if (!Array.isArray(orderItems)) {
    throw new EfrisError('Cannot fiscalize order: order items are not a list.', {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }

  const lines = [];
  for (const [index, item] of orderItems.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item.voidProcessed === true || item.status === 'VOIDED' || item.complimentary === true) continue;

    const quantity = finitePositive(item.quantity ?? item.qty ?? 1, `item ${index + 1} quantity`);
    const originalUnitPrice = finitePositive(item.unitPrice ?? item.price ?? item.unit_price, `item ${index + 1} price`);
    const rawGross = Number(item.payableAmount ?? item.total ?? originalUnitPrice * quantity);
    if (!Number.isFinite(rawGross) || rawGross < 0) {
      throw new EfrisError(`Cannot fiscalize order: item ${index + 1} total is invalid.`, {
        statusCode: 400,
        code: 'EFRIS_INVALID_ORDER',
      });
    }
    const gross = roundAmount(rawGross);
    if (gross <= 0) continue;

    const goodsCategoryId = String(
      item.efris_commodity_category_code || item.efris_goods_category_id || '',
    ).trim();
    const goodsCategoryName = String(item.efris_goods_category_name || '').trim();
    const unitOfMeasure = String(item.efris_measure_unit || item.efris_unit_of_measure || '').trim();
    const taxCategoryCode = String(item.efris_tax_category || item.efris_tax_category_code || '').trim();
    if (!goodsCategoryId || !unitOfMeasure) {
      throw new EfrisError(
        `Menu item "${item.name || item.menu_name || index + 1}" needs EFRIS goods category and unit mappings before fiscalization.`,
        { statusCode: 400, code: 'EFRIS_MENU_MAPPING_REQUIRED' },
      );
    }

    if (item.efris_tax_rate == null || !taxCategoryCode) {
      throw new EfrisError(
        `Menu item "${item.name || item.menu_name || index + 1}" needs EFRIS tax rate and tax category mappings.`,
        { statusCode: 400, code: 'EFRIS_MENU_MAPPING_REQUIRED' },
      );
    }
    const taxRateInput = Number(item.efris_tax_rate);
    const taxRate = taxRateInput > 1 ? taxRateInput / 100 : taxRateInput;
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
      throw new EfrisError(`Menu item "${item.name || index + 1}" has an invalid EFRIS tax rate.`, {
        statusCode: 400,
        code: 'EFRIS_INVALID_TAX_RATE',
      });
    }
    const net = taxRate === 0 ? gross : roundAmount(gross / (1 + taxRate));
    const tax = roundAmount(gross - net);
    lines.push({
      item,
      orderNumber: lines.length,
      quantity,
      gross,
      net,
      tax,
      taxRate,
      taxCategoryCode,
      goodsCategoryId,
      goodsCategoryName,
      unitOfMeasure,
      goodsCode: String(
        item.efris_goods_code || item.goodsCode || item.menu_item_id || item.id || item.name || `KURAX-${index + 1}`,
      ),
      paymentMode: includePaymentMode
        ? paymentMode(item.payment_method || item.paymentMethod)
        : null,
    });
  }

  if (lines.length === 0) {
    throw new EfrisError('Cannot fiscalize order: it contains no taxable sale items.', {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }
  return lines;
}

export function buildT109Payload(order, taxpayer, { env = process.env, now = new Date() } = {}) {
  const parsedItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  if (!Array.isArray(parsedItems)) {
    throw new EfrisError('Cannot fiscalize order: order items are not a list.', {
      statusCode: 400,
      code: 'EFRIS_INVALID_ORDER',
    });
  }
  const items = parsedItems
    .map((item) => ({
      ...item,
      payment_method: item?.payment_method || item?.paymentMethod || order.payment_method,
    }));
  const hasExplicitPaymentLines = Array.isArray(order.efris_payment_lines)
    && order.efris_payment_lines.length > 0;
  const lines = eligibleItems(items, { includePaymentMode: !hasExplicitPaymentLines });
  const groupedTax = new Map();
  const groupedPayments = new Map();
  for (const line of lines) {
    const taxKey = `${line.taxCategoryCode}:${line.taxRate}`;
    const taxGroup = groupedTax.get(taxKey) || {
      taxCategoryCode: line.taxCategoryCode,
      taxRate: line.taxRate,
      netAmount: 0,
      taxAmount: 0,
      grossAmount: 0,
    };
    taxGroup.netAmount += line.net;
    taxGroup.taxAmount += line.tax;
    taxGroup.grossAmount += line.gross;
    groupedTax.set(taxKey, taxGroup);

    if (line.paymentMode) {
      const paymentGroup = groupedPayments.get(line.paymentMode) || { amount: 0, orderNumber: String(line.orderNumber) };
      paymentGroup.amount += line.gross;
      groupedPayments.set(line.paymentMode, paymentGroup);
    }
  }

  const netAmount = roundAmount(lines.reduce((total, line) => total + line.net, 0));
  const taxAmount = roundAmount(lines.reduce((total, line) => total + line.tax, 0));
  const grossAmount = roundAmount(lines.reduce((total, line) => total + line.gross, 0));
  if (hasExplicitPaymentLines) {
    groupedPayments.clear();
    let paymentTotal = 0;
    for (const payment of order.efris_payment_lines) {
      const amount = Number(payment.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new EfrisError('Cashier split payment lines must contain positive amounts.', {
          statusCode: 400,
          code: 'EFRIS_INVALID_PAYMENT_LINES',
        });
      }
      const mode = paymentMode(payment.method);
      const paymentGroup = groupedPayments.get(mode) || { amount: 0, orderNumber: '0' };
      paymentGroup.amount += amount;
      groupedPayments.set(mode, paymentGroup);
      paymentTotal += amount;
    }
    if (Math.abs(paymentTotal - grossAmount) > 0.01) {
      throw new EfrisError(
        `Cashier split payment total ${paymentTotal.toFixed(2)} does not match goods total ${grossAmount.toFixed(2)}.`,
        { statusCode: 409, code: 'EFRIS_PAYMENT_TOTAL_MISMATCH' },
      );
    }
  }
  const referenceNo = `KURAX-NEW-${order.id}`;
  const taxpayerInfo = taxpayer?.taxpayer || taxpayer || {};
  const taxpayerBranch = taxpayer?.taxpayerBranch || {};
  const buyer = order.buyerDetails && typeof order.buyerDetails === 'object'
    ? order.buyerDetails
    : {};
  const buyerTin = String(buyer.buyerTin || order.buyer_tin || '').trim();
  const buyerType = String(buyer.buyerType || (buyerTin ? '0' : '1'));
  const isBusinessToConsumer = ['1', 'B2C'].includes(buyerType.toUpperCase());
  const buyerLegalName = String(
    buyer.buyerLegalName
      || order.customer_name
      || order.customerName
      || (isBusinessToConsumer ? 'Walk-in Customer' : ''),
  ).trim();
  return {
    sellerDetails: {
      tin: env.EFRIS_TIN || EXPECTED_TIN,
      ninBrn: taxpayerInfo.ninBrn || '',
      legalName: taxpayerInfo.legalName || 'Kurax Food Lounge & Bistro',
      businessName: taxpayerInfo.businessName || 'Kurax Food Lounge & Bistro',
      address: taxpayerBranch.placeOfBusiness || taxpayerInfo.placeOfBusiness || '',
      emailAddress: taxpayerInfo.contactEmail || '',
      referenceNo,
      branchId: taxpayerBranch.id || '',
      isCheckReferenceNo: '0',
    },
    basicInformation: {
      invoiceNo: '',
      antifakeCode: '',
      deviceNo: env.EFRIS_DEVICE_NO || EXPECTED_DEVICE_NO,
      issuedDate: eatTimestamp(now),
      operator: String(order.staff_name || order.staff_id || 'Kurax POS').slice(0, 100),
      currency: 'UGX',
      invoiceType: '1',
      invoiceKind: '1',
      dataSource: '103',
      isBatch: '0',
    },
    buyerDetails: {
      buyerTin,
      buyerNinBrn: String(buyer.buyerNinBrn || order.buyer_nin_brn || ''),
      buyerPassportNum: String(buyer.buyerPassportNum || ''),
      buyerLegalName,
      buyerBusinessName: String(buyer.buyerBusinessName || ''),
      buyerAddress: String(buyer.buyerAddress || order.customer_address || ''),
      buyerEmail: String(buyer.buyerEmail || order.customer_email || ''),
      buyerMobilePhone: String(buyer.buyerMobilePhone || order.customer_phone || ''),
      buyerLinePhone: String(buyer.buyerLinePhone || ''),
      buyerPlaceOfBusi: String(buyer.buyerPlaceOfBusi || ''),
      buyerType,
      buyerCitizenship: String(buyer.buyerCitizenship || ''),
      buyerSector: String(buyer.buyerSector || ''),
      buyerReferenceNo: String(buyer.buyerReferenceNo || ''),
    },
    goodsDetails: lines.map((line) => {
      const originalGross = roundAmount(finitePositive(
        line.item.unitPrice ?? line.item.price ?? line.item.unit_price,
        `item ${line.orderNumber} price`,
      ) * line.quantity);
      const discount = roundAmount(Math.max(0, originalGross - line.gross));
      return {
        item: String(line.item.name || line.item.menu_name || line.item.item || `Item ${line.orderNumber}`),
        itemCode: line.goodsCode,
        qty: line.quantity,
        unitOfMeasure: line.unitOfMeasure,
        unitPrice: formatAmount(line.gross / line.quantity),
        total: formatAmount(line.gross),
        taxRate: String(line.taxRate),
        tax: formatAmount(line.tax),
        discountTotal: discount > 0 ? formatAmount(discount) : '',
        discountTaxRate: discount > 0 ? String(line.taxRate) : '',
        orderNumber: line.orderNumber,
        discountFlag: discount > 0 ? '1' : '2',
        deemedFlag: '2',
        exciseFlag: '2',
        goodsCategoryId: line.goodsCategoryId,
        goodsCategoryName: line.goodsCategoryName,
        vatApplicableFlag: line.taxRate > 0 ? '1' : '0',
      };
    }),
    taxDetails: [...groupedTax.values()].map((tax) => ({
      taxCategoryCode: tax.taxCategoryCode,
      netAmount: formatAmount(tax.netAmount),
      taxRate: String(tax.taxRate),
      taxAmount: formatAmount(tax.taxAmount),
      grossAmount: formatAmount(tax.grossAmount),
    })),
    summary: {
      netAmount: formatAmount(netAmount),
      taxAmount: formatAmount(taxAmount),
      grossAmount: formatAmount(grossAmount),
      itemCount: lines.length,
      modeCode: '1',
      remarks: `POS order ${referenceNo}`,
      qrCode: '',
    },
    payWay: [...groupedPayments.entries()].map(([mode, payment]) => ({
      paymentMode: mode,
      paymentAmount: formatAmount(payment.amount),
      orderNumber: payment.orderNumber,
    })),
  };
}

export function extractFiscalMetadata(content) {
  const basicInfo = content?.basicInformation || {};
  const fdn = content?.fdn || content?.FDN || basicInfo.fdn || basicInfo.invoiceId;
  const verificationCode = content?.antifakeCode || basicInfo.antifakeCode;
  const qrCode = content?.summary?.qrCode || content?.qrCode || basicInfo.qrCode;
  if (!fdn || !verificationCode || !qrCode) {
    throw new EfrisError('EFRIS T109 response omitted the FDN, verification code, or QR code.', {
      code: 'EFRIS_INVALID_RESPONSE',
    });
  }
  return { fdn: String(fdn), verificationCode: String(verificationCode), qrCode: String(qrCode) };
}

export function createEfrisService({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
} = {}) {
  let privateKeyPromise;
  let symmetricKeyCache = null;
  let taxpayerSession = null;

  function ensureConfigured() {
    assertSandboxConfiguration(env);
    if (!env.EFRIS_USERNAME || !env.EFRIS_TAXPAYER_ID || !env.EFRIS_DEVICE_MAC) {
      throw new EfrisError('Configure EFRIS_USERNAME, EFRIS_TAXPAYER_ID, and EFRIS_DEVICE_MAC for the sandbox device.', {
        statusCode: 503,
        code: 'EFRIS_CREDENTIALS_MISSING',
      });
    }
    if (typeof fetchImpl !== 'function') {
      throw new EfrisError('The Node.js fetch API is not available.', { statusCode: 503, code: 'EFRIS_FETCH_UNAVAILABLE' });
    }
  }

  async function getPrivateKey() {
    if (!privateKeyPromise) {
      const configuredPath = env.EFRIS_PRIVATE_KEY_PATH;
      if (!configuredPath) {
        throw new EfrisError('EFRIS_PRIVATE_KEY_PATH is not configured.', { statusCode: 503, code: 'EFRIS_KEY_MISSING' });
      }
      const keyPath = path.isAbsolute(configuredPath)
        ? configuredPath
        : path.resolve(process.cwd(), configuredPath);
      privateKeyPromise = readFile(keyPath, 'utf8').catch((error) => {
        privateKeyPromise = null;
        throw new EfrisError(`Could not load the EFRIS private key at ${keyPath}: ${error.message}`, {
          statusCode: 503,
          code: 'EFRIS_KEY_MISSING',
        });
      });
    }
    return privateKeyPromise;
  }

  async function post(envelope) {
    let response;
    try {
      response = await fetchImpl(EFRIS_TEST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(25000),
      });
    } catch (error) {
      throw new EfrisError(`Could not reach the EFRIS test service: ${error.message}`, { code: 'EFRIS_NETWORK_ERROR' });
    }
    if (!response.ok) {
      throw new EfrisError(`EFRIS test service returned HTTP ${response.status}.`, { code: 'EFRIS_HTTP_ERROR' });
    }
    try {
      return await response.json();
    } catch {
      throw new EfrisError('EFRIS returned a non-JSON response.', { code: 'EFRIS_INVALID_RESPONSE' });
    }
  }

  function envelope(interfaceCode, content, { encrypted = false, taxpayerId = '' } = {}) {
    return {
      data: {
        content,
        signature: '',
        dataDescription: {
          codeType: encrypted ? '1' : '0',
          encryptCode: encrypted ? '2' : '1',
          zipCode: '0',
        },
      },
      globalInfo: buildGlobalInfo(interfaceCode, { env, now: now(), taxpayerId }),
      returnStateInfo: { returnCode: '', returnMessage: '' },
    };
  }

  async function requestPlain(interfaceCode) {
    const response = await post(envelope(interfaceCode, ''));
    assertSuccessfulResponse(response, interfaceCode);
    return parseJsonContent(response.data);
  }

  async function getSymmetricKey({ refresh = false } = {}) {
    ensureConfigured();
    if (!refresh && symmetricKeyCache && Date.now() - symmetricKeyCache.fetchedAt < KEY_CACHE_MS) {
      return symmetricKeyCache.key;
    }

    const response = await post(envelope('T104', ''));
    assertSuccessfulResponse(response, 'T104 key exchange');
    const content = parseJsonContent(response.data);
    const encryptedKey = content?.passowrdDes || content?.passwordDes;
    if (!encryptedKey) {
      throw new EfrisError('EFRIS T104 response did not contain an encrypted symmetric key.', {
        code: 'EFRIS_INVALID_RESPONSE',
      });
    }
    let decrypted;
    try {
      decrypted = privateDecrypt({
        key: await getPrivateKey(),
        padding: constants.RSA_PKCS1_PADDING,
      }, decodeBase64(encryptedKey, 'encrypted symmetric key'));
    } catch (error) {
      throw new EfrisError(`Could not decrypt the EFRIS T104 symmetric key: ${error.message}`, {
        statusCode: 503,
        code: 'EFRIS_KEY_DECRYPTION_FAILED',
      });
    }
    let key = decrypted;
    const decryptedText = decrypted.toString('utf8');
    try {
      const possibleBase64 = Buffer.from(decryptedText, 'base64');
      if ([8, 16, 24, 32].includes(possibleBase64.length)) key = possibleBase64;
    } catch {
      key = decrypted;
    }
    if (key.length === 8) key = Buffer.concat([key, key]);
    if (![16, 24, 32].includes(key.length)) {
      throw new EfrisError('EFRIS T104 returned a symmetric key with an unsupported length.', {
        code: 'EFRIS_INVALID_RESPONSE',
      });
    }
    symmetricKeyCache = { key, fetchedAt: Date.now() };
    return key;
  }

  async function requestEncrypted(interfaceCode, content, {
    taxpayerId = '',
    allowPartialFailure = false,
  } = {}) {
    const key = await getSymmetricKey();
    const allowedCodes = allowPartialFailure ? ['45'] : [];
    const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
    const encryptedContent = Buffer.concat([
      cipher.update(JSON.stringify(content), 'utf8'),
      cipher.final(),
    ]).toString('base64');
    const signer = createSign('RSA-SHA1');
    signer.update(encryptedContent);
    signer.end();
    const signedContent = signer.sign(await getPrivateKey(), 'base64');
    const request = envelope(interfaceCode, encryptedContent, { encrypted: true, taxpayerId });
    request.data.signature = signedContent;

    let response = await post(request);
    try {
      assertSuccessfulResponse(response, interfaceCode, allowedCodes);
    } catch (error) {
      if (error.code === 'EFRIS_REJECTED' && /code (02|03|15)\b/.test(error.message)) {
        const refreshedKey = await getSymmetricKey({ refresh: true });
        const retryCipher = createCipheriv(`aes-${refreshedKey.length * 8}-ecb`, refreshedKey, null);
        const retryContent = Buffer.concat([
          retryCipher.update(JSON.stringify(content), 'utf8'),
          retryCipher.final(),
        ]).toString('base64');
        const retrySigner = createSign('RSA-SHA1');
        retrySigner.update(retryContent);
        retrySigner.end();
        const retry = envelope(interfaceCode, retryContent, { encrypted: true, taxpayerId });
        retry.data.signature = retrySigner.sign(await getPrivateKey(), 'base64');
        response = await post(retry);
        assertSuccessfulResponse(response, interfaceCode, allowedCodes);
        const parsed = parseJsonContent(response.data, { key: refreshedKey });
        if (!allowPartialFailure) return parsed;
        const state = response?.returnStateInfo || response?.globalInfo?.returnStateInfo || {};
        return {
          content: parsed,
          returnCode: String(state.returnCode ?? ''),
          returnMessage: String(state.returnMessage ?? ''),
        };
      }
      throw error;
    }
    const parsed = parseJsonContent(response.data, { key });
    if (!allowPartialFailure) return parsed;
    const state = response?.returnStateInfo || response?.globalInfo?.returnStateInfo || {};
    return {
      content: parsed,
      returnCode: String(state.returnCode ?? ''),
      returnMessage: String(state.returnMessage ?? ''),
    };
  }

  async function ensureTaxpayerSession() {
    if (!taxpayerSession) {
      taxpayerSession = validateTaxpayerSession(await requestEncrypted('T103', {}), env);
    }
    return taxpayerSession;
  }

  async function queryCommodityCategories() {
    ensureConfigured();
    return requestPlain('T123');
  }

  async function queryGoods({ goodsCode = '', pageNo = '1', pageSize = '10' } = {}) {
    ensureConfigured();
    const session = await ensureTaxpayerSession();
    const query = { pageNo: String(pageNo), pageSize: String(pageSize) };
    if (goodsCode) query.goodsCode = String(goodsCode);
    const content = await requestEncrypted('T127', query, { taxpayerId: session.taxpayer.id });
    if (!Array.isArray(content?.records)) {
      throw new EfrisError('EFRIS T127 response did not contain a records list.', {
        code: 'EFRIS_INVALID_RESPONSE',
      });
    }
    return content;
  }

  async function syncMenuItem(menu) {
    ensureConfigured();
    const mappings = getEfrisMenuMappings(menu, env);
    if (mappings.efris_goods_type_code === '102'
      && (mappings.efris_commodity_category_code !== '90101501'
        || mappings.efris_measure_unit !== '102')) {
      throw new EfrisError(
        `Non-stock hospitality item "${menu.name || menu.id}" must use restaurant commodity 90101501 and service unit 102.`,
        { statusCode: 400, code: 'EFRIS_INVALID_GOODS' },
      );
    }
    if (menu.efris_synced === true) {
      return { synced: true, alreadySynced: true, goodsCode: mappings.efris_goods_code };
    }

    const session = await ensureTaxpayerSession();
    const goodsPage = await queryGoods({ goodsCode: mappings.efris_goods_code });
    const existing = goodsPage.records.some((record) => (
      String(record.goodsCode || '').trim() === mappings.efris_goods_code
    ));
    let operationType = existing ? '102' : '101';
    const price = Number(menu.price || 0);
    if (!Number.isFinite(price) || price < 0) {
      throw new EfrisError(`Menu item "${menu.name || menu.id}" has an invalid EFRIS goods price.`, {
        statusCode: 400,
        code: 'EFRIS_INVALID_GOODS',
      });
    }
    const goods = {
      operationType,
      goodsName: String(menu.name || '').trim(),
      goodsCode: mappings.efris_goods_code,
      measureUnit: mappings.efris_measure_unit,
      unitPrice: formatAmount(price),
      currency: '101',
      commodityCategoryId: mappings.efris_commodity_category_code,
      haveExciseTax: '102',
      description: String(menu.description || '').trim(),
      stockPrewarning: '0',
      havePieceUnit: '102',
      haveOtherUnit: '102',
      goodsTypeCode: mappings.efris_goods_type_code,
    };
    if (!goods.goodsName) {
      throw new EfrisError(`Menu item "${menu.id || ''}" needs a name before EFRIS goods sync.`, {
        statusCode: 400,
        code: 'EFRIS_INVALID_GOODS',
      });
    }
    let uploadResult = await requestEncrypted('T130', [goods], {
      taxpayerId: session.taxpayer.id,
      allowPartialFailure: true,
    });
    const resultItemsFor = (content) => Array.isArray(content)
      ? content
      : ['goodsList', 'goodsInfoList', 'records', 'resultList']
        .flatMap((key) => Array.isArray(content?.[key]) ? content[key] : []);
    let resultItems = resultItemsFor(uploadResult.content);
    let refusal = resultItems.find((item) => (
      item?.returnCode != null && !['00', '0'].includes(String(item.returnCode))
    ));
    if (operationType === '101'
      && /goodsCode already exists/i.test(`${refusal?.returnMessage || ''} ${uploadResult.returnMessage || ''}`)) {
      operationType = '102';
      uploadResult = await requestEncrypted('T130', [{ ...goods, operationType }], {
        taxpayerId: session.taxpayer.id,
        allowPartialFailure: true,
      });
      resultItems = resultItemsFor(uploadResult.content);
      refusal = resultItems.find((item) => (
        item?.returnCode != null && !['00', '0'].includes(String(item.returnCode))
      ));
    }
    if (refusal || (uploadResult.returnCode && uploadResult.returnCode !== '00')) {
      throw new EfrisError(
        `EFRIS T130 rejected "${mappings.efris_goods_code}": ${refusal?.returnMessage || uploadResult.returnMessage || `return code ${refusal?.returnCode || uploadResult.returnCode}`}`,
        { code: 'EFRIS_GOODS_SYNC_REJECTED' },
      );
    }
    return { synced: true, alreadySynced: false, goodsCode: mappings.efris_goods_code, operationType };
  }

  async function stockInGoods({
    goodsCode,
    measureUnit,
    goodsTypeCode = '101',
    quantity,
    unitPrice,
    remarks = 'Opening stock',
    stockInDate = eatTimestamp(now()).slice(0, 10),
  }) {
    ensureConfigured();
    const normalizedGoodsCode = String(goodsCode || '').trim();
    const normalizedMeasureUnit = String(measureUnit || '').trim();
    if (!normalizedGoodsCode || !normalizedMeasureUnit) {
      throw new EfrisError('EFRIS stock-in requires a goods code and measure unit.', {
        statusCode: 400,
        code: 'EFRIS_INVALID_STOCK_IN',
      });
    }
    const normalizedGoodsTypeCode = String(goodsTypeCode || '').trim();
    if (!['101', '102'].includes(normalizedGoodsTypeCode)) {
      throw new EfrisError('EFRIS stock-in requires a supported goods type code.', {
        statusCode: 400,
        code: 'EFRIS_INVALID_STOCK_IN',
      });
    }
    const normalizedQuantity = finitePositive(quantity, 'stock-in quantity', 'EFRIS stock-in');
    const normalizedUnitPrice = finitePositive(unitPrice, 'stock-in unit price', 'EFRIS stock-in');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(stockInDate))) {
      throw new EfrisError('EFRIS stock-in date must use YYYY-MM-DD format.', {
        statusCode: 400,
        code: 'EFRIS_INVALID_STOCK_IN',
      });
    }

    const session = await ensureTaxpayerSession();
    const content = await requestEncrypted('T131', {
      goodsStockIn: {
        operationType: '101',
        supplierTin: '',
        supplierName: 'Opening Balance',
        adjustType: '',
        remarks: String(remarks || 'Opening stock'),
        stockInDate: String(stockInDate),
        stockInType: '102',
        productionBatchNo: '',
        productionDate: '',
        branchId: String(session.taxpayerBranch?.id || ''),
        invoiceNo: '',
        isCheckBatchNo: '',
        rollBackIfError: '',
        goodsTypeCode: normalizedGoodsTypeCode,
      },
      goodsStockInItem: [{
        commodityGoodsId: '',
        goodsCode: normalizedGoodsCode,
        measureUnit: normalizedMeasureUnit,
        quantity: normalizedQuantity,
        unitPrice: normalizedUnitPrice,
        remarks: '',
        fuelTankId: '',
        lossQuantity: '',
        originalQuantity: '',
      }],
    }, { taxpayerId: session.taxpayer.id });
    assertSuccessfulStockIn(content);
    return {
      stockedIn: true,
      goodsCode: normalizedGoodsCode,
      quantity: normalizedQuantity,
      unitPrice: normalizedUnitPrice,
      response: content,
    };
  }

  return {
    isEnabled: () => String(env.EFRIS_ENABLED).toLowerCase() === 'true',
    getServerTime: async () => {
      ensureConfigured();
      const localNow = now();
      const content = await requestPlain('T101');
      const serverTime = content?.currentTime || content?.serverTime;
      if (typeof serverTime !== 'string' || !serverTime) {
        throw new EfrisError('EFRIS T101 response did not include server time.', { code: 'EFRIS_INVALID_RESPONSE' });
      }
      const eatDate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(serverTime)
        ? new Date(`${serverTime.replace(' ', 'T')}+03:00`)
        : new Date(serverTime);
      if (Number.isNaN(eatDate.getTime())) {
        throw new EfrisError('EFRIS T101 returned an unrecognized server time.', {
          code: 'EFRIS_INVALID_RESPONSE',
        });
      }
      const clockOffsetSeconds = Math.round((eatDate.getTime() - localNow.getTime()) / 1000);
      return {
        serverTime,
        localTime: eatTimestamp(localNow),
        clockOffsetSeconds,
        clockSynced: Math.abs(clockOffsetSeconds) <= 600,
      };
    },
    signIn: async () => {
      ensureConfigured();
      return ensureTaxpayerSession();
    },
    queryCommodityCategories,
    queryGoods,
    syncMenuItem,
    stockInGoods,
    fiscalizeOrder: async (order) => {
      ensureConfigured();
      await ensureTaxpayerSession();
      const payload = buildT109Payload(order, taxpayerSession, { env, now: now() });
      const content = await requestEncrypted('T109', payload, { taxpayerId: taxpayerSession.taxpayer.id });
      return { ...extractFiscalMetadata(content), response: content };
    },
  };
}
