import test from 'node:test';
import assert from 'node:assert/strict';
import {
  constants,
  createDecipheriv,
  createVerify,
  generateKeyPairSync,
  publicEncrypt,
} from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildComplimentaryPaymentItems,
  buildGlobalInfo,
  buildT109Payload,
  createEfrisService,
  eatTimestamp,
  expandComboFiscalItem,
  extractFiscalMetadata,
  resolveFiscalizationItems,
} from '../services/efrisService.js';
import { getEfrisMenuMappings } from '../helpers/efrisMenu.js';

test('EFRIS maps prepared items as hospitality services and only packaged drinks as goods', () => {
  const baristaMappings = getEfrisMenuMappings({
    id: 311,
    name: 'Fresh Juice',
    station: 'Barista',
    category: 'Drinks & Cocktails',
    efris_goods_code: 'KURAX-ITEM-311',
    efris_goods_type_code: '101',
    efris_measure_unit: '101',
    efris_commodity_category_code: '50202306',
  });

  test('Minute Maid maps as a stock-tracked packaged beverage', () => {
    const mappings = getEfrisMenuMappings({
      id: 44,
      name: 'MINUTE MAID',
      category: 'Juices',
      price: 5000,
    });
    assert.equal(mappings.efris_goods_type_code, '101');
    assert.equal(mappings.efris_measure_unit, '101');
    assert.equal(mappings.efris_commodity_category_code, '50202306');
  });
  assert.equal(baristaMappings.efris_goods_code, 'KURAX-HOSP-311');
  assert.equal(baristaMappings.efris_goods_type_code, '102');
  assert.equal(baristaMappings.efris_commodity_category_code, '90101501');
  assert.equal(baristaMappings.efris_measure_unit, '102');
  const legacyServiceMappings = getEfrisMenuMappings({
    id: 314,
    name: 'Barista Blend',
    station: 'Barista',
    efris_goods_code: 'KURAX-SVC-314',
    efris_goods_type_code: '102',
    efris_commodity_category_code: '50202306',
  });
  assert.equal(legacyServiceMappings.efris_goods_code, 'KURAX-HOSP-314');
  const baristaCategoryMappings = getEfrisMenuMappings({
    id: 312,
    name: 'Mocktail',
    category: 'Barista',
  });
  assert.equal(baristaCategoryMappings.efris_goods_type_code, '102');
  assert.equal(baristaCategoryMappings.efris_commodity_category_code, '90101501');

  const kitchenMappings = getEfrisMenuMappings({
    id: 7,
    name: 'Beef Burger',
    station: 'Kitchen',
  });
  assert.equal(kitchenMappings.efris_goods_type_code, '102');
  assert.equal(kitchenMappings.efris_commodity_category_code, '90101501');
  assert.equal(kitchenMappings.efris_measure_unit, '102');

  const cocktailMappings = getEfrisMenuMappings({
    id: 57,
    name: 'SKY BLUE DROP',
    category: 'Drinks & Cocktails',
    station: 'Barman',
    efris_goods_code: 'KURAX-ITEM-57',
    efris_goods_type_code: '101',
    efris_commodity_category_code: '50202207',
  });
  assert.equal(cocktailMappings.efris_goods_code, 'KURAX-HOSP-57');
  assert.equal(cocktailMappings.efris_goods_type_code, '102');
  assert.equal(cocktailMappings.efris_commodity_category_code, '90101501');

  const packagedDrinkMappings = getEfrisMenuMappings({
    id: 313,
    name: 'Bottled Water 500ml',
    category: 'Drinks & Cocktails',
    station: 'Barman',
  });
  assert.equal(packagedDrinkMappings.efris_goods_type_code, '101');
  const pouredSpiritMappings = getEfrisMenuMappings({
    id: 315,
    name: 'House Whisky',
    category: 'Drinks & Cocktails',
    station: 'Barman',
    shot_inventory_item_id: 27,
    shot_volume_ml: 50,
  });
  assert.equal(pouredSpiritMappings.efris_goods_type_code, '102');
});

test('EFRIS global info uses the dedicated sandbox device and T101 fields', () => {
  const globalInfo = buildGlobalInfo('T101', {
    env: {
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
      EFRIS_DEVICE_MAC: '00:11:22:33:44:55',
    },
    now: new Date('2026-12-14T15:49:26.926Z'),
  });
  assert.equal(globalInfo.appId, 'AP04');
  assert.equal(globalInfo.version, '1.1.20190601');
  assert.equal(globalInfo.requestCode, 'TP');
  assert.equal(globalInfo.responseCode, 'TA');
  assert.equal(globalInfo.tin, '1002130363');
  assert.equal(globalInfo.deviceNo, '1002130363_01');
  assert.equal(globalInfo.deviceMAC, '00:11:22:33:44:55');
  assert.equal(globalInfo.interfaceCode, 'T101');
  assert.match(globalInfo.dataExchangeId, /^[A-F0-9]{32}$/);
  assert.match(eatTimestamp(new Date('2026-12-14T15:49:26.926Z')), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('T109 payload prefixes the local reference and maps paid POS lines', () => {
  const payload = buildT109Payload({
    id: 42,
    staff_name: 'Cashier',
    payment_method: 'Cash',
    items: [{
      name: 'Beef Burger',
      menu_item_id: 7,
      quantity: 2,
      price: 25000,
      efris_goods_code: 'KURAX-ITEM-7',
      efris_commodity_category_code: '10101501',
      efris_goods_category_name: 'Prepared food',
      efris_measure_unit: '101',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  }, { taxpayerBranch: { id: 'URA-BRANCH-ID', branchCode: '00' } }, {
    env: {
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
    },
  });
  assert.equal(payload.basicInformation.invoiceNo, '');
  assert.equal(payload.sellerDetails.referenceNo, 'KURAX-NEW-42');
  assert.equal(payload.summary.modeCode, '1');
  assert.equal(payload.basicInformation.deviceNo, '1002130363_01');
  assert.equal(payload.sellerDetails.branchId, 'URA-BRANCH-ID');
  assert.equal(payload.buyerDetails.buyerType, '1');
  assert.equal(payload.buyerDetails.buyerTin, '');
  assert.equal(payload.buyerDetails.buyerLegalName, 'Walk-in Customer');
  assert.equal(payload.goodsDetails[0].qty, 2);
  assert.equal(payload.goodsDetails[0].item, 'Beef Burger');
  assert.equal(payload.goodsDetails[0].itemCode, 'KURAX-ITEM-7');
  assert.equal(payload.goodsDetails[0].goodsCategoryId, '10101501');
  assert.equal(payload.goodsDetails[0].orderNumber, 0);
  assert.equal(payload.goodsDetails[0].discountFlag, '2');
  assert.equal(payload.goodsDetails[0].discountTotal, '');
  assert.equal(payload.goodsDetails[0].discountTaxRate, '');
  assert.equal(payload.payWay[0].paymentMode, '102');
  const businessPayload = buildT109Payload({
    id: 45,
    buyer_tin: '1002003004',
    payment_method: 'Cash',
    items: [{
      name: 'Beef Burger',
      quantity: 1,
      price: 25000,
      efris_goods_code: 'KURAX-ITEM-7',
      efris_commodity_category_code: '10101501',
      efris_measure_unit: '101',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  }, {});
  assert.equal(businessPayload.buyerDetails.buyerType, '0');
  assert.equal(businessPayload.buyerDetails.buyerTin, '1002003004');
  const discountedPayload = buildT109Payload({
    id: 46,
    payment_method: 'Cash',
    items: [{
      name: 'Beef Burger',
      quantity: 1,
      price: 30000,
      total: 25000,
      efris_goods_code: 'KURAX-ITEM-7',
      efris_commodity_category_code: '10101501',
      efris_measure_unit: '101',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  }, {});
  assert.equal(discountedPayload.goodsDetails[0].discountFlag, '1');
  assert.equal(discountedPayload.goodsDetails[0].discountTotal, '5000.00');
  assert.equal(discountedPayload.goodsDetails[0].discountTaxRate, '0.18');
  const sequencedPayload = buildT109Payload({
    id: 47,
    payment_method: 'Cash',
    items: [
      { name: 'Voided item', quantity: 1, price: 10000, voidProcessed: true },
      {
        name: 'First active item',
        quantity: 1,
        price: 10000,
        efris_goods_code: 'KURAX-ITEM-8',
        efris_commodity_category_code: '10101501',
        efris_measure_unit: '101',
        efris_tax_category: '01',
        efris_tax_rate: 0.18,
      },
      {
        name: 'Second active item',
        quantity: 1,
        price: 10000,
        efris_goods_code: 'KURAX-ITEM-9',
        efris_commodity_category_code: '10101501',
        efris_measure_unit: '101',
        efris_tax_category: '01',
        efris_tax_rate: 0.18,
      },
    ],
  }, {});
  assert.deepEqual(sequencedPayload.goodsDetails.map((item) => item.orderNumber), [0, 1]);
});

test('combo fiscalization expands to the registered menu components and preserves the combo total', () => {
  const items = expandComboFiscalItem({
    id: 2,
    combo_id: 2,
    type: 'combo',
    name: 'CHICKEN CHIPS COMBO',
    price: 45000,
    quantity: 1,
    payment_method: 'Cash',
  }, [
    { menu_item_id: 7, name: 'Chicken', category: 'Food', station: 'Kitchen', unit_price: 30000, quantity: 1 },
    { menu_item_id: 8, name: 'Chips', category: 'Food', station: 'Kitchen', unit_price: 15000, quantity: 1 },
  ]);
  const payload = buildT109Payload({
    id: 42,
    staff_name: 'Cashier',
    payment_method: 'Cash',
    items: items.map((item) => ({
      ...item,
      efris_goods_code: `KURAX-HOSP-${item.menu_item_id}`,
      efris_commodity_category_code: '90101501',
      efris_measure_unit: '102',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    })),
  }, {});

  assert.deepEqual(payload.goodsDetails.map(({ item, itemCode }) => ({ item, itemCode })), [
    { item: 'Chicken', itemCode: 'KURAX-HOSP-7' },
    { item: 'Chips', itemCode: 'KURAX-HOSP-8' },
  ]);
  assert.equal(payload.goodsDetails.reduce((sum, item) => sum + Number(item.total), 0), 45000);
  assert.throws(
    () => expandComboFiscalItem({ name: 'Empty combo' }, []),
    { code: 'EFRIS_COMBO_COMPONENTS_REQUIRED' },
  );
});

test('T109 tax summaries include the rounded tax from every goods line', () => {
  const payload = buildT109Payload({
    id: 48,
    payment_method: 'Cash',
    items: ['Item one', 'Item two'].map((name) => ({
      name,
      quantity: 1,
      price: 0.04,
      total: 0.04,
      efris_goods_code: name,
      efris_commodity_category_code: '90101501',
      efris_measure_unit: '102',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    })),
  }, {});

  assert.deepEqual(payload.goodsDetails.map((item) => item.tax), ['0.01', '0.01']);
  assert.equal(payload.taxDetails[0].taxAmount, '0.02');
  assert.equal(payload.summary.taxAmount, '0.02');
  assert.equal(payload.taxDetails[0].grossAmount, '0.08');
  assert.equal(payload.taxDetails[0].netAmount, '0.06');
});

test('T109 refuses menu lines without explicit URA tax mappings', () => {
  assert.throws(() => buildT109Payload({
    id: 43,
    payment_method: 'Cash',
    items: [{
      name: 'Unmapped item',
      quantity: 1,
      price: 10000,
      efris_goods_category_id: '10101501',
      efris_unit_of_measure: 'PCS',
    }],
  }, {}), /tax rate and tax category mappings/i);
  assert.throws(() => buildT109Payload({ id: 44, items: null }, {}), /items are not a list/i);
});

test('cashier payment fiscalization requires its own item snapshot', () => {
  const itemSnapshot = [{ name: 'Bar item', quantity: 1, payableAmount: 25000 }];
  assert.equal(resolveFiscalizationItems({
    original_order_ids: [7],
    items: [],
  }, itemSnapshot), itemSnapshot);
  assert.equal(resolveFiscalizationItems({
    original_order_ids: [7],
    efris_fiscal_items: itemSnapshot,
    items: [{ name: 'Previously paid item', payableAmount: 27000 }],
  }), itemSnapshot);
  assert.equal(resolveFiscalizationItems({
    original_order_ids: [7],
    items: itemSnapshot,
  }), itemSnapshot);
  assert.throws(
    () => resolveFiscalizationItems({
      original_order_ids: [7],
      items: [],
    }),
    (error) => error.code === 'EFRIS_PAYMENT_ITEMS_MISSING',
  );
});

test('complimentary item payments fiscalize only the payable balance after the waiver', () => {
  const [item] = buildComplimentaryPaymentItems({
    name: 'Beef Burger',
    menu_item_id: 7,
    quantity: 1,
    price: 15000,
    complimentary: true,
    complimentaryWaivedAmount: 5000,
    payableAmount: 10000,
    efris_goods_code: 'KURAX-ITEM-7',
    efris_commodity_category_code: '10101501',
    efris_goods_category_name: 'Prepared food',
    efris_measure_unit: '101',
    efris_tax_category: '01',
    efris_tax_rate: 0.18,
  }, 'Cash', 10000);
  const payload = buildT109Payload({
    id: 'COMP-PAY-92',
    payment_method: 'Cash',
    efris_payment_lines: [{ method: 'Cash', amount: 10000 }],
    items: [item],
  }, {});

  assert.equal(item.complimentary, false);
  assert.equal(item.price, 10000);
  assert.equal(payload.summary.grossAmount, '10000.00');
  assert.equal(payload.goodsDetails[0].discountFlag, '2');
  assert.equal(payload.goodsDetails[0].discountTotal, '');
  assert.equal(payload.goodsDetails[0].unitPrice, '10000.00');
  assert.equal(payload.payWay[0].paymentAmount, '10000.00');
  assert.equal(payload.taxDetails[0].grossAmount, '10000.00');
  assert.throws(
    () => buildComplimentaryPaymentItems({
      complimentary: true,
      complimentaryWaivedAmount: 15000,
      payableAmount: 0,
    }, 'Cash', 0),
    (error) => error.code === 'EFRIS_NO_TAXABLE_PAYMENT',
  );
  assert.throws(
    () => buildComplimentaryPaymentItems({
      complimentary: true,
      complimentaryWaivedAmount: 5000,
      payableAmount: 10000,
    }, 'Cash', 5000),
    (error) => error.code === 'EFRIS_PAYMENT_TOTAL_MISMATCH',
  );
});

test('T109 groups cashier split tenders into one payment breakdown matching the full sale', () => {
  const order = {
    id: 48,
    payment_method: 'Split',
    efris_payment_lines: [
      { method: 'Cash', amount: 20000 },
      { method: 'Card', amount: 10000 },
      { method: 'Cash', amount: 5000 },
    ],
    items: [{
      name: 'Paid dish',
      quantity: 1,
      price: 35000,
      efris_goods_code: 'KURAX-ITEM-48',
      efris_commodity_category_code: '90101501',
      efris_measure_unit: '101',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  };
  const payload = buildT109Payload(order, {});
  assert.deepEqual(payload.payWay.map((payment) => ({
    paymentMode: payment.paymentMode,
    paymentAmount: payment.paymentAmount,
  })), [
    { paymentMode: '102', paymentAmount: '25000.00' },
    { paymentMode: '106', paymentAmount: '10000.00' },
  ]);
  assert.equal(payload.summary.grossAmount, '35000.00');
  assert.throws(
    () => buildT109Payload({
      ...order,
      efris_payment_lines: [{ method: 'Cash', amount: 10000 }],
    }, {}),
    (error) => error.code === 'EFRIS_PAYMENT_TOTAL_MISMATCH',
  );
});

test('T109 includes credit as a payment mode for the full sale value', () => {
  const payload = buildT109Payload({
    id: 49,
    payment_method: 'Momo-MTN',
    efris_payment_lines: [
      { method: 'Momo-MTN', amount: 10000 },
      { method: 'Credit', amount: 5000 },
    ],
    items: [{
      name: 'Paid dish',
      quantity: 1,
      price: 15000,
      payableAmount: 15000,
      efris_goods_code: 'KURAX-ITEM-49',
      efris_commodity_category_code: '90101501',
      efris_measure_unit: '101',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  }, {});

  assert.equal(payload.summary.grossAmount, '15000.00');
  assert.deepEqual(payload.payWay.map((payment) => ({
    paymentMode: payment.paymentMode,
    paymentAmount: payment.paymentAmount,
  })), [
    { paymentMode: '105', paymentAmount: '10000.00' },
    { paymentMode: '101', paymentAmount: '5000.00' },
  ]);
});

test('EFRIS service refuses production endpoints and disabled mode', async () => {
  const disabled = createEfrisService({
    env: {
      EFRIS_ENABLED: 'false',
      EFRIS_ENV: 'test',
      EFRIS_BASE_URL: 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation',
    },
  });
  await assert.rejects(() => disabled.getServerTime(), /disabled/i);

  const production = createEfrisService({
    env: {
      EFRIS_ENABLED: 'true',
      EFRIS_ENV: 'production',
      EFRIS_BASE_URL: 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation',
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
    },
  });
  await assert.rejects(() => production.getServerTime(), /test environment/i);
});

test('EFRIS global info does not invent username or taxpayer credentials', () => {
  const globalInfo = buildGlobalInfo('T101', {
    env: { EFRIS_TIN: '1002130363', EFRIS_DEVICE_NO: '1002130363_01' },
  });
  assert.equal(globalInfo.userName, '');
  assert.equal(globalInfo.taxpayerID, '');
});

test('EFRIS service requires the sandbox device MAC', async () => {
  const service = createEfrisService({
    env: {
      EFRIS_ENABLED: 'true',
      EFRIS_ENV: 'test',
      EFRIS_BASE_URL: 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation',
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
      EFRIS_USERNAME: 'sandbox-user',
      EFRIS_TAXPAYER_ID: 'sandbox-taxpayer',
    },
  });
  await assert.rejects(() => service.getServerTime(), /EFRIS_DEVICE_MAC/);
});

test('T103, T127, T130, T131 and T109 use RSA-SHA1 and refresh the key after code 15', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'efris-signature-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const privateKeyPath = path.join(directory, 'private.pem');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));

  const aesKeys = [
    Buffer.from('0123456789abcdef'),
    Buffer.from('fedcba9876543210'),
  ];
  let t103Request;
  const t131Requests = [];
  const t130Requests = [];
  const t109Requests = [];
  const interfaceCodes = [];
  let t104Count = 0;
  const service = createEfrisService({
    env: {
      EFRIS_ENABLED: 'true',
      EFRIS_ENV: 'test',
      EFRIS_BASE_URL: 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation',
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
      EFRIS_USERNAME: 'sandbox-user',
      EFRIS_TAXPAYER_ID: 'sandbox-taxpayer',
      EFRIS_DEVICE_MAC: '00:11:22:33:44:55',
      EFRIS_PRIVATE_KEY_PATH: privateKeyPath,
    },
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      const interfaceCode = request.globalInfo.interfaceCode;
      interfaceCodes.push(interfaceCode);
      if (interfaceCode === 'T104') {
        const aesKey = aesKeys[Math.min(t104Count, aesKeys.length - 1)];
        t104Count += 1;
        const encryptedAesKey = publicEncrypt({
          key: publicKey,
          padding: constants.RSA_PKCS1_PADDING,
        }, aesKey).toString('base64');
        return {
          ok: true,
          json: async () => ({
            returnStateInfo: { returnCode: '00' },
            data: {
              content: Buffer.from(JSON.stringify({ passwordDes: encryptedAesKey })).toString('base64'),
              dataDescription: { codeType: '0', zipCode: '0' },
            },
          }),
        };
      }
      if (interfaceCode === 'T103') t103Request = request;
      if (interfaceCode === 'T131') t131Requests.push(request);
      if (interfaceCode === 'T130') t130Requests.push(request);
      if (interfaceCode === 'T109') t109Requests.push(request);
      let responseContent;
      let returnCode = '00';
      let returnMessage = 'Success';
      let zipCode = '0';
      if (interfaceCode === 'T103') {
        responseContent = {
          taxpayer: { id: 'sandbox-taxpayer', tin: '1002130363' },
          taxpayerBranch: { id: 'sandbox-branch-id', branchCode: '00' },
          device: { deviceNo: '1002130363_01' },
        };
      } else if (interfaceCode === 'T131') {
        responseContent = { stockInNo: 'TEST-STOCK-IN-1', returnCode: '00', returnMessage: 'Success' };
      } else if (interfaceCode === 'T127') {
        const existingGoods = t130Requests.length === 2 ? [{ goodsCode: 'KURAX-HOSP-45' }] : [];
        responseContent = {
          page: { pageNo: '1', pageSize: '10', totalSize: String(existingGoods.length), pageCount: '1' },
          records: existingGoods,
        };
      } else if (interfaceCode === 'T123') {
        zipCode = '1';
        responseContent = [{
          commodityCategoryCode: '50202306',
          commodityCategoryName: 'Soft drinks',
          isLeafNode: '101',
        }];
      } else if (interfaceCode === 'T130') {
        if ([1, 3, 5].includes(t130Requests.length)) {
          responseContent = [{
            goodsCode: {
              1: 'KURAX-HOSP-42',
              3: 'KURAX-HOSP-45',
              5: 'KURAX-HOSP-46',
            }[t130Requests.length],
            returnCode: '00',
            returnMessage: 'Success',
          }];
        } else if (t130Requests.length === 4) {
          returnCode = '45';
          returnMessage = 'Partial failure!';
          responseContent = [{
            goodsCode: 'KURAX-HOSP-46',
            returnCode: '45',
            returnMessage: 'goodsCode already exists!',
          }];
        } else {
          returnCode = '45';
          returnMessage = 'Partial failure!';
          responseContent = [{
            goodsCode: 'KURAX-ITEM-43',
            returnCode: '45',
            returnMessage: 'Invalid commodity category code',
          }];
        }
      } else if (interfaceCode === 'T109') {
        if (t109Requests.length === 1) {
          returnCode = '15';
          returnMessage = 'Data decryption error!';
          responseContent = {};
        } else {
          responseContent = {
            basicInformation: { invoiceId: 'TEST-FDN-123', antifakeCode: 'TEST-VERIFY-123' },
            summary: { qrCode: 'https://efristest.ura.go.ug/verify/TEST-FDN-123' },
          };
        }
      } else {
        throw new Error(`Unexpected EFRIS test interface ${interfaceCode}.`);
      }
      return {
        ok: true,
        json: async () => ({
          returnStateInfo: { returnCode, returnMessage },
          data: {
            content: (zipCode === '1'
              ? gzipSync(Buffer.from(JSON.stringify(responseContent)))
              : Buffer.from(JSON.stringify(responseContent))).toString('base64'),
            dataDescription: { codeType: '0', zipCode },
          },
        }),
      };
    },
  });

  await service.signIn();
  await assert.rejects(() => service.stockInGoods({
    goodsCode: 'KURAX-ITEM-78',
    measureUnit: '101',
    quantity: 0,
    unitPrice: 50000,
  }), /positive number/);
  const stockIn = await service.stockInGoods({
    goodsCode: 'KURAX-ITEM-78',
    measureUnit: '101',
    quantity: 8.967,
    unitPrice: 50000,
    remarks: 'Opening stock - inventory count',
  });
  assert.equal(stockIn.stockedIn, true);
  assert.equal(stockIn.quantity, 8.967);
  const categories = await service.queryCommodityCategories();
  assert.equal(categories[0].commodityCategoryCode, '50202306');
  const result = await service.syncMenuItem({
    id: 42,
    name: 'Chicken Caesar Salad',
    category: 'Fast Foods',
    price: 25000,
    efris_goods_code: 'KURAX-HOSP-42',
    efris_goods_type_code: '102',
    efris_commodity_category_code: '90101501',
    efris_measure_unit: '102',
    efris_tax_category: '01',
    efris_tax_rate: 0.18,
  });
  assert.equal(result.synced, true);
  assert.equal(result.operationType, '101');
  await assert.rejects(() => service.syncMenuItem({
    id: 43,
    name: 'Test Beverage',
    category: 'Drinks',
    price: 25000,
    efris_goods_code: 'KURAX-ITEM-43',
    efris_commodity_category_code: '50202300',
    efris_measure_unit: '101',
    efris_tax_category: '01',
    efris_tax_rate: 0.18,
  }), /Invalid commodity category code/);
  const baristaSync = await service.syncMenuItem({
    id: 45,
    name: 'Mint, Cucumber, Ginger',
    station: 'Barista',
    category: 'Drinks',
    price: 20000,
    efris_goods_code: 'KURAX-ITEM-45',
    efris_goods_type_code: '101',
    efris_commodity_category_code: '50202306',
    efris_measure_unit: '101',
    efris_tax_category: '01',
    efris_tax_rate: 0.18,
  });
  assert.equal(baristaSync.synced, true);
  assert.equal(baristaSync.operationType, '102');
  const duplicateSync = await service.syncMenuItem({
    id: 46,
    name: 'Barista Mocktail',
    station: 'Barista',
    category: 'Drinks',
    price: 18000,
    efris_goods_code: 'KURAX-ITEM-46',
    efris_goods_type_code: '101',
    efris_commodity_category_code: '50202306',
    efris_measure_unit: '101',
    efris_tax_category: '01',
    efris_tax_rate: 0.18,
  });
  assert.equal(duplicateSync.goodsCode, 'KURAX-HOSP-46');
  assert.equal(duplicateSync.operationType, '102');
  const fiscal = await service.fiscalizeOrder({
    id: 44,
    is_paid: true,
    status: 'Paid',
    total: 25000,
    payment_method: 'Cash',
    items: [{
      id: 42,
      name: 'Chicken Caesar Salad',
      quantity: 1,
      price: 25000,
      efris_goods_code: 'KURAX-HOSP-42',
      efris_commodity_category_code: '90101501',
      efris_measure_unit: '102',
      efris_tax_category: '01',
      efris_tax_rate: 0.18,
    }],
  });
  assert.equal(fiscal.fdn, 'TEST-FDN-123');
  assert.equal(fiscal.verificationCode, 'TEST-VERIFY-123');
  assert.equal(fiscal.qrCode, 'https://efristest.ura.go.ug/verify/TEST-FDN-123');
  assert.equal(t104Count, 2);
  assert.deepEqual(interfaceCodes, [
    'T104', 'T103', 'T131', 'T123', 'T127', 'T130', 'T127', 'T130',
    'T127', 'T130', 'T127', 'T130', 'T130', 'T109', 'T104', 'T109',
  ]);

  for (const request of [t103Request, ...t131Requests, ...t130Requests, ...t109Requests]) {
    const verifier = createVerify('RSA-SHA1');
    verifier.update(request.data.content);
    verifier.end();
    assert.equal(verifier.verify(publicKey, request.data.signature, 'base64'), true);
  }

  const decryptRequestContent = (request, key) => {
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    return Buffer.concat([
      decipher.update(Buffer.from(request.data.content, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  };
  const goodsContent = decryptRequestContent(t130Requests[0], aesKeys[0]);
  const [goods] = JSON.parse(goodsContent.toString('utf8'));
  const baristaGoodsContent = decryptRequestContent(t130Requests[2], aesKeys[0]);
  const [baristaGoods] = JSON.parse(baristaGoodsContent.toString('utf8'));
  const duplicateAttempt = JSON.parse(decryptRequestContent(t130Requests[3], aesKeys[0]))[0];
  const duplicateRetry = JSON.parse(decryptRequestContent(t130Requests[4], aesKeys[0]))[0];
  const stockInContent = JSON.parse(decryptRequestContent(t131Requests[0], aesKeys[0]));
  assert.equal(stockInContent.goodsStockIn.operationType, '101');
  assert.equal(stockInContent.goodsStockIn.stockInType, '102');
  assert.equal(stockInContent.goodsStockIn.supplierName, 'Opening Balance');
  assert.equal(stockInContent.goodsStockIn.branchId, 'sandbox-branch-id');
  assert.equal(stockInContent.goodsStockIn.goodsTypeCode, '101');
  assert.deepEqual(stockInContent.goodsStockInItem[0], {
    commodityGoodsId: '',
    goodsCode: 'KURAX-ITEM-78',
    measureUnit: '101',
    quantity: 8.967,
    unitPrice: 50000,
    remarks: '',
    fuelTankId: '',
    lossQuantity: '',
    originalQuantity: '',
  });
  assert.equal(goods.goodsCode, 'KURAX-HOSP-42');
  assert.equal(baristaGoods.goodsCode, 'KURAX-HOSP-45');
  assert.equal(baristaGoods.operationType, '102');
  assert.equal(baristaGoods.goodsTypeCode, '102');
  assert.equal(baristaGoods.measureUnit, '102');
  assert.equal(baristaGoods.commodityCategoryId, '90101501');
  assert.equal(duplicateAttempt.operationType, '101');
  assert.equal(duplicateRetry.operationType, '102');
  assert.equal(duplicateRetry.goodsCode, 'KURAX-HOSP-46');
  assert.equal(goods.measureUnit, '102');
  assert.equal(goods.commodityCategoryId, '90101501');
  assert.equal(goods.currency, '101');
  assert.equal(goods.haveExciseTax, '102');
  assert.equal(goods.goodsTypeCode, '102');
  assert.equal(goods.stockPrewarning, '0');
  assert.equal(goods.havePieceUnit, '102');
  assert.equal(goods.haveOtherUnit, '102');
  assert.equal(JSON.parse(decryptRequestContent(t109Requests[0], aesKeys[0])).goodsDetails[0].itemCode, 'KURAX-HOSP-42');
  assert.equal(JSON.parse(decryptRequestContent(t109Requests[1], aesKeys[1])).goodsDetails[0].itemCode, 'KURAX-HOSP-42');
  assert.equal(JSON.parse(decryptRequestContent(t109Requests[1], aesKeys[1])).buyerDetails.buyerType, '1');
  assert.equal(JSON.parse(decryptRequestContent(t109Requests[1], aesKeys[1])).buyerDetails.buyerLegalName, 'Walk-in Customer');
  assert.equal(JSON.parse(decryptRequestContent(t109Requests[1], aesKeys[1])).sellerDetails.branchId, 'sandbox-branch-id');
  const [fiscalizedGoods] = JSON.parse(decryptRequestContent(t109Requests[1], aesKeys[1])).goodsDetails;
  assert.equal(fiscalizedGoods.discountFlag, '2');
  assert.equal(fiscalizedGoods.discountTotal, '');
});

test('T109 metadata uses URA invoiceId as the fiscal document number', () => {
  assert.deepEqual(extractFiscalMetadata({
    basicInformation: {
      invoiceId: 'URA-FDN-123',
      invoiceNo: 'KURAX-NEW-42',
      antifakeCode: 'VERIFY-123',
    },
    summary: { qrCode: 'QR-CONTENT' },
  }), {
    fdn: 'URA-FDN-123',
    verificationCode: 'VERIFY-123',
    qrCode: 'QR-CONTENT',
  });
  assert.throws(() => extractFiscalMetadata({
    basicInformation: { invoiceNo: 'KURAX-NEW-42', antifakeCode: 'VERIFY-123' },
    summary: { qrCode: 'QR-CONTENT' },
  }), /omitted the FDN/i);
});

test('T101 contacts only the sandbox and reports EAT clock offset', async () => {
  let requestUrl;
  const service = createEfrisService({
    env: {
      EFRIS_ENABLED: 'true',
      EFRIS_ENV: 'test',
      EFRIS_BASE_URL: 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation',
      EFRIS_TIN: '1002130363',
      EFRIS_DEVICE_NO: '1002130363_01',
      EFRIS_USERNAME: 'sandbox-user',
      EFRIS_TAXPAYER_ID: 'sandbox-taxpayer',
      EFRIS_DEVICE_MAC: '00:11:22:33:44:55',
    },
    now: () => new Date('2026-12-14T15:49:26.000Z'),
    fetchImpl: async (url) => {
      requestUrl = url;
      return {
        ok: true,
        json: async () => ({
          returnStateInfo: { returnCode: '00', returnMessage: 'Success' },
          data: {
            content: Buffer.from(JSON.stringify({ currentTime: '2026-12-14 18:49:26' })).toString('base64'),
            dataDescription: { codeType: '0', zipCode: '0' },
          },
        }),
      };
    },
  });
  const result = await service.getServerTime();
  assert.equal(requestUrl, 'https://efristest.ura.go.ug/efrisws/ws/taapp/getInformation');
  assert.equal(result.clockOffsetSeconds, 0);
  assert.equal(result.clockSynced, true);
});
