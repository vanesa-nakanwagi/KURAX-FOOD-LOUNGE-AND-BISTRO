import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Boxes, Package, Pencil, Plus, Search, TrendingUp } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import API_URL from '../../config/api';
import { useData } from '../../customer/components/context/DataContext';
import InventoryWorkflows from './InventoryWorkflows';
import Pagination from '../components/Pagination';
import { defaultPurchaseConversionFactor, inventoryUnitsForStation, normalizeInventoryUnit } from './inventoryUnits';

const defaultForm = {
  item_name: '',
  quantity: '',
  unit: 'kg',
  purchase_unit: 'kg',
  purchase_conversion_factor: '1',
  unit_cost: '',
  supplier_name: 'KURAX PRIMARY SUPPLIER',
  payment_method: 'Cash',
  location_name: 'MAIN STORE',
  station: 'KITCHEN',
  category: 'General',
  minimum_stock_level: '0',
  transaction_date: '',
  late_entry_reason: '',
  late_entry_approved: false,
};

const INVENTORY_SECTIONS = [
  { slug: '', label: 'Inventory Dashboard' },
  { slug: 'items', label: 'Inventory Items' },
  { slug: 'recipe-costing', label: 'Recipe Costing' },
  { slug: 'main-store', label: 'Main Store' },
  { slug: 'kitchen', label: 'Kitchen' },
  { slug: 'bar', label: 'Bar' },
  { slug: 'barista', label: 'Barista' },
  { slug: 'purchases', label: 'Purchases' },
  { slug: 'opening-stock', label: 'Opening Stock' },
  { slug: 'transfers', label: 'Transfers' },
  { slug: 'recipes', label: 'Recipes' },
  { slug: 'consumption', label: 'Consumption' },
  { slug: 'waste', label: 'Waste' },
  { slug: 'stock-counts', label: 'Stock Counts' },
  { slug: 'adjustments', label: 'Adjustments' },
  { slug: 'valuation', label: 'Valuation' },
  { slug: 'reports', label: 'Inventory Reports' },
];

function currency(value) {
  const number = Number(value || 0);
  return new Intl.NumberFormat('en-UG', {
    style: 'currency',
    currency: 'UGX',
    maximumFractionDigits: 0,
  }).format(number);
}

function previousBusinessDate(value) {
  const businessDate = value || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const date = new Date(`${businessDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function inventoryStation(value) {
  const station = String(value || 'KITCHEN').trim().toUpperCase();
  if (station === 'CHEF') return 'KITCHEN';
  if (station === 'BARMAN') return 'BAR';
  return station;
}

function staffAuthHeaders() {
  try {
    const token = JSON.parse(localStorage.getItem('kurax_user') || '{}').token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export default function InventoryManagement() {
  const { businessDate } = useData();
  const location = useLocation();
  const navigate = useNavigate();
  const selectedSlug = location.pathname.replace('/accountant/inventory', '').split('/').filter(Boolean)[0] || '';
  const currentSection = INVENTORY_SECTIONS.find((section) => section.slug === selectedSlug) || INVENTORY_SECTIONS[0];
  const [stats, setStats] = useState({
    total_inventory_value: 0,
    total_items: 0,
    low_stock_items: 0,
    out_of_stock_items: 0,
    total_purchases: 0,
    total_consumption: 0,
    total_waste: 0,
  });
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [purchaseSearch, setPurchaseSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(defaultForm);
  const [catalogForm, setCatalogForm] = useState({
    item_name: '',
    category: 'General',
    unit: 'kg',
    station: 'KITCHEN',
    location_id: '',
    minimum_stock_level: '0',
    opening_quantity: '',
    opening_unit_cost: '',
    opening_business_date: '',
    equity_account_code: '',
    opening_notes: 'Opening stock at system handover',
  });
  const [saving, setSaving] = useState(false);
  const [catalogSaving, setCatalogSaving] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [locations, setLocations] = useState([]);
  const [relatedData, setRelatedData] = useState({});
  const [relatedDataError, setRelatedDataError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    setPage(1);
  }, [currentSection.slug]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [dashboardRes, itemsRes, locationsRes] = await Promise.all([
        fetch(`${API_URL}/api/inventory/dashboard`),
        fetch(`${API_URL}/api/inventory/items`),
        fetch(`${API_URL}/api/inventory/locations`),
      ]);

      const dashboard = dashboardRes.ok ? await dashboardRes.json() : {};
      const collectedItems = itemsRes.ok ? await itemsRes.json() : [];
      const collectedLocations = locationsRes.ok ? await locationsRes.json() : [];

      setStats({
        total_inventory_value: Number(dashboard.total_inventory_value || 0),
        total_items: Number(dashboard.total_items || 0),
        low_stock_items: Number(dashboard.low_stock_items || 0),
        out_of_stock_items: Number(dashboard.out_of_stock_items || 0),
        total_purchases: Number(dashboard.total_purchases || 0),
        total_consumption: Number(dashboard.total_consumption || 0),
        total_waste: Number(dashboard.total_waste || 0),
      });
      setItems(collectedItems);
      setLocations(collectedLocations);
    } catch (error) {
      console.error('Inventory dashboard load failed:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadRelatedData = async () => {
    setRelatedDataError('');
    const endpointsBySection = {
      '': ['purchases'],
      purchases: ['purchases'],
      items: ['opening-inventory/options'],
      'opening-stock': ['opening-inventory', 'opening-inventory/options'],
      transfers: ['transfers'],
      recipes: ['recipes?station=ALL', 'recipes/menu-items?station=ALL'],
      'recipe-costing': ['recipes?station=ALL'],
      consumption: ['consumption'],
      waste: ['waste'],
      'stock-counts': ['stock-counts'],
      adjustments: ['adjustments'],
      reports: ['reports/menu-items-without-recipes', 'reports/inventory-activity'],
    };
    const endpoints = endpointsBySection[currentSection.slug] || [];
    const errors = [];
    const entries = await Promise.all(endpoints.map(async (endpoint) => {
      const key = endpoint.startsWith('recipes?') ? 'recipes' : endpoint;
      try {
        const response = await fetch(`${API_URL}/api/inventory/${endpoint}`, { headers: staffAuthHeaders() });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Unable to load ${endpoint} (HTTP ${response.status}).`);
        return [key, result];
      } catch (error) {
        console.error(`Inventory ${endpoint} history load failed:`, error);
        errors.push(`${endpoint}: ${error.message || 'Unable to load records.'}`);
        return [key, []];
      }
    }));
    setRelatedData(Object.fromEntries(entries));
    setRelatedDataError(errors.join(' '));
  };

  const runInventoryAction = async (path, payload, method, successMessage) => {
    setActionMessage('');
    setActionError('');
    try {
      const response = await fetch(`${API_URL}/api/inventory/${path}`, {
        method: method || 'POST',
        headers: { ...staffAuthHeaders(), 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(payload || {}) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Inventory request failed.');
      setActionMessage(successMessage || 'Inventory updated.');
      await Promise.all([loadData(), loadRelatedData()]);
      return result;
    } catch (error) {
      setActionError(error.message || 'Inventory request failed.');
      return null;
    }
  };

  useEffect(() => {
    loadData();
    loadRelatedData();
  }, [currentSection.slug]);

  const lowStockItems = useMemo(
    () => items.filter((item) => String(item.stock_status || '').includes('LOW') || Number(item.current_quantity || 0) <= Number(item.minimum_stock_level || 0)),
    [items]
  );
  const visibleItems = useMemo(() => {
    if (currentSection.slug === 'main-store') return items.filter((item) => String(item.location_name || '').toLowerCase() === 'main store');
    if (['kitchen', 'bar', 'barista'].includes(currentSection.slug)) return items.filter((item) => String(item.station || '').toLowerCase() === currentSection.slug);
    if (currentSection.slug === 'reports') return lowStockItems;
    return items;
  }, [currentSection.slug, items, lowStockItems]);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visibleItems.length / pageSize)));
  const paginatedItems = useMemo(
    () => visibleItems.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [visibleItems, currentPage, pageSize]
  );
  const isStockSection = ['', 'items', 'main-store', 'kitchen', 'bar', 'barista', 'valuation'].includes(currentSection.slug);
  const showPurchaseForm = currentSection.slug === '';
  const workflowSections = ['purchases', 'opening-stock', 'transfers', 'recipes', 'recipe-costing', 'consumption', 'waste', 'stock-counts', 'adjustments', 'reports'];
  const dashboardPurchaseLines = useMemo(() => (relatedData.purchases || []).flatMap((purchase) => (
    (purchase.items || []).map((item) => ({ purchase, item }))
  )), [relatedData.purchases]);
  const filteredDashboardPurchaseLines = useMemo(() => {
    const query = purchaseSearch.trim().toLowerCase();
    if (!query) return dashboardPurchaseLines;
    return dashboardPurchaseLines.filter(({ purchase, item }) => [
      purchase.id,
      purchase.business_date,
      purchase.receipt_number,
      purchase.supplier_name,
      purchase.payment_method,
      item.item_name,
      item.quantity,
      item.unit,
    ].some((value) => String(value ?? '').toLowerCase().includes(query)));
  }, [dashboardPurchaseLines, purchaseSearch]);
  const openingStockOptions = relatedData['opening-inventory/options'] || {};
  const openingEquityAccounts = openingStockOptions.equity_accounts || [];
  const openingQuantity = Number(catalogForm.opening_quantity || 0);
  const liveBusinessDate = businessDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
  const editingItemHasStock = Boolean(editingItem && (
    Number(editingItem.current_quantity || 0) > 0 || Number(editingItem.inventory_value || 0) > 0
  ));
  const isPurchaseCostCorrection = Boolean(editingItem && editForm
    && Number(editForm.current_quantity) === Number(editingItem.current_quantity)
    && Number(editForm.unit_cost) !== Number(editingItem.unit_cost)
    && Number(editingItem.current_quantity) > 0);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSaving(true);

    try {
      const payload = {
        supplier_name: form.supplier_name || 'KURAX PRIMARY SUPPLIER',
        payment_method: form.payment_method,
        transaction_date: form.transaction_date || undefined,
        request_id: `purchase-${crypto.randomUUID()}`,
        late_entry_reason: form.late_entry_reason || undefined,
        late_entry_approved: form.late_entry_approved,
        items: [{
          item_name: form.item_name,
          quantity: Number(form.quantity || 0),
          unit: form.unit,
          unit_cost: form.unit_cost,
          category: form.category,
          minimum_stock_level: Number(form.minimum_stock_level || 0),
          location_name: form.location_name,
          station: form.station,
          stock_unit: form.unit,
          purchase_unit: form.purchase_unit,
          purchase_conversion_factor: form.purchase_conversion_factor,
        }],
      };

      const response = await fetch(`${API_URL}/api/inventory/purchases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || 'Purchase failed.');
      }

      setForm(defaultForm);
      await Promise.all([loadData(), loadRelatedData()]);
      alert('Purchase recorded successfully.');
    } catch (error) {
      alert(error.message || 'Unable to record purchase.');
    } finally {
      setSaving(false);
    }
  };

  const createCatalogItem = async (event) => {
    event.preventDefault();
    setActionError('');
    const startingQuantity = Number(catalogForm.opening_quantity || 0);
    const startingUnitCost = Number(catalogForm.opening_unit_cost || 0);
    const location = locations.find((item) => String(item.id) === String(catalogForm.location_id));
    const unitOptions = inventoryUnitsForStation(catalogForm.station);
    const unit = normalizeInventoryUnit(catalogForm.unit);
    if (!Number.isFinite(startingQuantity) || startingQuantity < 0) {
      setActionError('Enter a valid non-negative opening quantity.');
      return;
    }
    if (!location) {
      setActionError('Choose an active storage location.');
      return;
    }
    if (!unitOptions.includes(unit)) {
      setActionError(`Choose a stock unit supported by the ${catalogForm.station || 'selected'} department.`);
      return;
    }
    if (startingQuantity > 0) {
      if (!Number.isFinite(startingUnitCost) || startingUnitCost <= 0) {
        setActionError('Enter a positive unit cost for the opening stock.');
        return;
      }
      if (!openingStockOptions.capabilities?.can_post) {
        setActionError('Opening-stock posting is unavailable. Refresh the page and try again.');
        return;
      }
      if (!openingEquityAccounts.some((account) => account.code === catalogForm.equity_account_code)) {
        setActionError('Choose an active opening balance equity account.');
        return;
      }
      if (String(catalogForm.opening_notes || '').trim().length < 3) {
        setActionError('Enter a count or handover reference of at least 3 characters.');
        return;
      }
      const openingValue = Math.round((startingQuantity * startingUnitCost + Number.EPSILON) * 100) / 100;
      if (!window.confirm(`Create this item and post ${startingQuantity} ${unit} at UGX ${startingUnitCost.toLocaleString()} per ${unit} (total UGX ${openingValue.toLocaleString()}) to inventory and the General Ledger?`)) return;
    }

    setCatalogSaving(true);
    try {
      const itemPayload = {
        item_name: catalogForm.item_name,
        category: catalogForm.category,
        unit,
        base_unit: unit,
        purchase_unit: unit,
        purchase_conversion_factor: 1,
        minimum_stock_level: Number(catalogForm.minimum_stock_level || 0),
        current_quantity: 0,
        unit_cost: 0,
        location_id: Number(location.id),
        location_name: location.name,
        station: catalogForm.station,
      };
      const result = await runInventoryAction(
        startingQuantity > 0 ? 'items/opening-stock' : 'items',
        startingQuantity > 0
          ? {
            ...itemPayload,
            opening_stock: {
              quantity: startingQuantity,
              unit_cost: startingUnitCost,
              business_date: catalogForm.opening_business_date || previousBusinessDate(businessDate),
              equity_account_code: catalogForm.equity_account_code,
              notes: catalogForm.opening_notes,
            },
          }
          : itemPayload,
        'POST',
        startingQuantity > 0
          ? 'Item created and opening stock posted to inventory and the General Ledger.'
          : 'Inventory item created with zero stock.',
      );
      if (result) {
        setCatalogForm((current) => ({
          ...current,
          item_name: '',
          opening_quantity: '',
          opening_unit_cost: '',
        }));
      }
    } finally {
      setCatalogSaving(false);
    }
  };

  const startEditingItem = (item) => {
    const station = inventoryStation(item.station);
    setEditingItem(item);
    setEditForm({
      item_name: item.item_name || '',
      category: item.category || 'General',
      station,
      unit: normalizeInventoryUnit(item.unit || 'kg'),
      purchase_unit: normalizeInventoryUnit(item.purchase_unit || item.unit || 'kg'),
      purchase_conversion_factor: String(item.purchase_conversion_factor || '1'),
      minimum_stock_level: String(item.minimum_stock_level ?? 0),
      current_quantity: String(item.current_quantity ?? 0),
      unit_cost: String(item.unit_cost ?? 0),
      payment_method: '',
      location_id: String(item.location_id || ''),
    });
    setActionError('');
    setActionMessage('');
  };

  const saveItemEdit = async (event) => {
    event.preventDefault();
    if (!editingItem || !editForm) return;
    setActionError('');

    const station = inventoryStation(editForm.station);
    const unit = normalizeInventoryUnit(editForm.unit);
    const purchaseUnit = normalizeInventoryUnit(editForm.purchase_unit);
    const quantity = Number(editForm.current_quantity);
    const unitCost = Number(editForm.unit_cost);
    const minimumStock = Number(editForm.minimum_stock_level);
    const conversionFactor = Number(editForm.purchase_conversion_factor);
    const locationId = Number(editForm.location_id);
    const hasCurrentStock = editingItemHasStock;
    const stockLocationId = Number(editingItem.location_id || 0);

    if (!String(editForm.item_name || '').trim()) {
      setActionError('Enter an item name.');
      return;
    }
    if (!inventoryUnitsForStation(station).includes(unit)
      || !inventoryUnitsForStation(station).includes(purchaseUnit)) {
      setActionError(`Choose stock and purchase units supported by the ${station} department.`);
      return;
    }
    if (![quantity, unitCost, minimumStock, conversionFactor].every(Number.isFinite)
      || quantity < 0
      || unitCost < 0
      || minimumStock < 0
      || conversionFactor <= 0
      || (quantity > 0 && unitCost <= 0)) {
      setActionError('Enter valid non-negative stock values, and a positive unit cost when stock is on hand.');
      return;
    }
    if (!locations.some((location) => Number(location.id) === locationId)) {
      setActionError('Choose an active storage location.');
      return;
    }
    if (hasCurrentStock && (
      station !== inventoryStation(editingItem.station)
      || unit !== normalizeInventoryUnit(editingItem.unit || 'kg')
      || locationId !== stockLocationId
    )) {
      setActionError('Department, stock unit, and location cannot be changed while stock is on hand. Use Transfers to move stock.');
      return;
    }

    const isPurchaseCostCorrection = quantity === Number(editingItem.current_quantity)
      && unitCost !== Number(editingItem.unit_cost)
      && quantity > 0;
    if (isPurchaseCostCorrection && !String(editForm.payment_method || '').trim()) {
      setActionError('Choose the payment method used for this purchase cost correction.');
      return;
    }

    const stockChanged = quantity !== Number(editingItem.current_quantity || 0)
      || unitCost !== Number(editingItem.unit_cost || 0);
    const confirmation = isPurchaseCostCorrection
      ? 'This change updates inventory value and adjusts the selected payment balance by the cost difference. Continue?'
      : 'This change updates stock quantity or valuation and records the related inventory and accounting adjustments. Continue?';
    if (stockChanged && !window.confirm(confirmation)) return;

    setEditSaving(true);
    try {
      const result = await runInventoryAction(`items/${editingItem.id}`, {
        item_name: String(editForm.item_name).trim(),
        category: String(editForm.category || 'General').trim() || 'General',
        station,
        unit,
        purchase_unit: purchaseUnit,
        purchase_conversion_factor: conversionFactor,
        minimum_stock_level: minimumStock,
        current_quantity: quantity,
        unit_cost: unitCost,
        payment_method: isPurchaseCostCorrection ? editForm.payment_method : undefined,
        location_id: locationId,
      }, 'PATCH', 'Inventory item updated.');
      if (result) {
        setEditingItem(null);
        setEditForm(null);
      }
    } finally {
      setEditSaving(false);
    }
  };

  return (
    <div className="bg-[#f5f3ee] p-5 text-zinc-900">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.3em] text-yellow-600">Accountant</p>
            <h1 className="mt-2 text-3xl font-black uppercase italic tracking-tight">{currentSection.label}</h1>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-black uppercase tracking-widest text-zinc-800 shadow-sm"
          >
            Refresh Data
          </button>
        </div>

        <nav aria-label="Inventory sections" className="mb-6 flex gap-2 overflow-x-auto border-b border-zinc-200 pb-3">
          {INVENTORY_SECTIONS.map((section) => {
            const isActive = section.slug === currentSection.slug;
            return (
              <button
                key={section.slug || 'dashboard'}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => navigate(section.slug ? `/accountant/inventory/${section.slug}` : '/accountant/inventory')}
                className={`shrink-0 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${isActive ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-600 hover:bg-zinc-100'}`}
              >
                {section.label}
              </button>
            );
          })}
        </nav>

        {['', 'valuation'].includes(currentSection.slug) && <div className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <StatCard icon={<Boxes size={18} />} label="Inventory Value" value={currency(stats.total_inventory_value)} accent="amber" />
          <StatCard icon={<Package size={18} />} label="Items" value={String(stats.total_items)} accent="slate" />
          <StatCard icon={<AlertTriangle size={18} />} label="Low Stock" value={String(stats.low_stock_items)} accent="rose" />
          <StatCard icon={<TrendingUp size={18} />} label="Net Purchases" value={currency(stats.total_purchases)} accent="emerald" />
        </div>}

        {actionError && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{actionError}</p>}
        {actionMessage && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{actionMessage}</p>}

        {currentSection.slug === 'items' && (
          <section className="mb-6 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-black uppercase tracking-tight">Add inventory item</h2>
            <p className="mt-1 text-sm text-zinc-500">Enter the item details and, if stock is already on hand, its starting quantity and documented unit cost here. Saving with a positive quantity posts the opening stock and balanced journal immediately.</p>
            <form onSubmit={createCatalogItem} className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <Input label="Item name" value={catalogForm.item_name} onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, item_name: value })); }} required />
              <Input label="Category" value={catalogForm.category} onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, category: value })); }} required />
              <Select label="Department" value={catalogForm.station} onChange={(value) => {
                const allowedUnits = inventoryUnitsForStation(value);
                setActionError('');
                setCatalogForm((current) => ({ ...current, station: value, unit: allowedUnits.includes(current.unit) ? current.unit : allowedUnits[0] }));
              }} options={['KITCHEN', 'BAR', 'BARISTA'].map((value) => ({ value, label: value === 'KITCHEN' ? 'Food / Kitchen' : value }))} required />
              <Select label="Stock unit" value={catalogForm.unit} onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, unit: value })); }} options={inventoryUnitsForStation(catalogForm.station).map((value) => ({ value, label: value }))} required />
              <Select label="Storage location" value={catalogForm.location_id} onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, location_id: value })); }} options={[{ value: '', label: 'Select a storage location' }, ...locations.map((location) => ({ value: String(location.id), label: location.name }))]} required />
              <Input label="Minimum stock level" type="number" min="0" value={catalogForm.minimum_stock_level} onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, minimum_stock_level: value })); }} />
              <div className="md:col-span-2 xl:col-span-4">
                <h3 className="text-sm font-black uppercase tracking-wide text-zinc-800">Starting stock (optional)</h3>
                <p className="mt-1 text-xs text-zinc-500">Leave quantity at zero to create a catalog-only item. A positive quantity requires unit cost and posts to inventory and the General Ledger.</p>
              </div>
              <Input
                label={`Opening quantity (${catalogForm.unit})`}
                type="number"
                min="0"
                step="0.001"
                value={catalogForm.opening_quantity}
                onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, opening_quantity: value })); }}
              />
              <Input
                label={`Cost per ${catalogForm.unit} (UGX)`}
                type="number"
                min="0"
                step="0.01"
                value={catalogForm.opening_unit_cost}
                onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, opening_unit_cost: value })); }}
                required={openingQuantity > 0}
              />
              {openingQuantity > 0 && (
                <>
                  <Input
                    label="Opening stock business date"
                    type="date"
                    max={liveBusinessDate}
                    value={catalogForm.opening_business_date || previousBusinessDate(liveBusinessDate)}
                    onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, opening_business_date: value })); }}
                    required
                  />
                  <Select
                    label="Opening balance equity account"
                    value={catalogForm.equity_account_code}
                    onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, equity_account_code: value })); }}
                    options={[
                      { value: '', label: 'Select an equity account' },
                      ...openingEquityAccounts.map((account) => ({ value: account.code, label: `${account.code} · ${account.name}` })),
                    ]}
                    required
                  />
                  <Input
                    label="Count / handover reference"
                    value={catalogForm.opening_notes}
                    onChange={(value) => { setActionError(''); setCatalogForm((current) => ({ ...current, opening_notes: value })); }}
                    required
                  />
                </>
              )}
              {relatedDataError && <p role="alert" className="md:col-span-2 xl:col-span-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{relatedDataError}</p>}
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={catalogSaving || !catalogForm.item_name || !locations.length || (openingQuantity > 0 && (!openingEquityAccounts.length || !openingStockOptions.capabilities?.can_post))}
                  className="rounded-lg bg-zinc-900 px-4 py-2.5 text-xs font-black uppercase tracking-widest text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:bg-zinc-300"
                >
                  {catalogSaving ? 'Saving…' : openingQuantity > 0 ? 'Create item and post stock' : 'Create zero-stock item'}
                </button>
              </div>
            </form>
          </section>
        )}

        {workflowSections.includes(currentSection.slug) ? (
          <InventoryWorkflows
            section={currentSection.slug}
            items={items}
            menuItems={relatedData['recipes/menu-items?station=ALL'] || []}
            locations={locations}
            records={relatedData}
            onAction={runInventoryAction}
            station="ALL"
          />
        ) : (
        <div className="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
          {isStockSection && <>
          <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-black uppercase tracking-tight">Current Inventory Stock</h2>
              <span className="rounded-full bg-zinc-100 px-2 py-1 text-[9px] font-black uppercase tracking-[0.2em] text-zinc-600">
                {visibleItems.length} items
              </span>
            </div>

            {editingItem && editForm && (
              <form onSubmit={saveItemEdit} className="mb-5 space-y-4 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <div>
                  <h3 className="font-black uppercase tracking-wide">Edit inventory item · {editingItem.item_name}</h3>
                  <p className="mt-1 text-xs text-zinc-600">Changing quantity records a stock adjustment. For a cost-only change, choose the payment method so the value difference updates that payment balance.</p>
                  {editingItemHasStock && (
                    <p className="mt-1 text-xs font-semibold text-amber-900">Department, stock unit, and location are locked while stock is on hand. Use Transfers to move stock.</p>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <Input label="Item name" value={editForm.item_name} onChange={(value) => setEditForm((current) => ({ ...current, item_name: value }))} required />
                  <Input label="Category" value={editForm.category} onChange={(value) => setEditForm((current) => ({ ...current, category: value }))} required />
                  <Select
                    label="Department"
                    value={editForm.station}
                    disabled={editingItemHasStock}
                    onChange={(value) => {
                      const units = inventoryUnitsForStation(value);
                      setEditForm((current) => {
                        const unit = units.includes(current.unit) ? current.unit : units[0];
                        const purchaseUnit = units.includes(current.purchase_unit) ? current.purchase_unit : unit;
                        const factor = defaultPurchaseConversionFactor(unit, purchaseUnit);
                        return {
                          ...current,
                          station: value,
                          unit,
                          purchase_unit: purchaseUnit,
                          purchase_conversion_factor: String(factor || 1),
                        };
                      });
                    }}
                    options={['KITCHEN', 'BAR', 'BARISTA'].map((value) => ({ value, label: value === 'KITCHEN' ? 'Food / Kitchen' : value }))}
                    required
                  />
                  <Select
                    label="Stock unit"
                    value={editForm.unit}
                    disabled={editingItemHasStock}
                    onChange={(value) => setEditForm((current) => {
                      const factor = defaultPurchaseConversionFactor(value, current.purchase_unit);
                      return {
                        ...current,
                        unit: value,
                        purchase_unit: factor === '' ? value : current.purchase_unit,
                        purchase_conversion_factor: factor === '' ? '1' : String(factor),
                      };
                    })}
                    options={inventoryUnitsForStation(editForm.station)}
                    required
                  />
                  <Select
                    label="Purchase unit"
                    value={editForm.purchase_unit}
                    onChange={(value) => setEditForm((current) => ({
                      ...current,
                      purchase_unit: value,
                      purchase_conversion_factor: String(defaultPurchaseConversionFactor(current.unit, value)),
                    }))}
                    options={inventoryUnitsForStation(editForm.station)}
                    required
                  />
                  <Input
                    label={`Stock units per ${editForm.purchase_unit}`}
                    type="number"
                    min="0.000001"
                    value={editForm.purchase_conversion_factor}
                    onChange={(value) => setEditForm((current) => ({ ...current, purchase_conversion_factor: value }))}
                    required
                  />
                  <Input label="Minimum stock level" type="number" min="0" step="0.001" value={editForm.minimum_stock_level} onChange={(value) => setEditForm((current) => ({ ...current, minimum_stock_level: value }))} required />
                  <Input label={`Current quantity (${editForm.unit})`} type="number" min="0" step="0.001" value={editForm.current_quantity} onChange={(value) => setEditForm((current) => ({ ...current, current_quantity: value }))} required />
                  <Input label={`Unit cost per ${editForm.unit} (UGX)`} type="number" min="0" step="0.01" value={editForm.unit_cost} onChange={(value) => setEditForm((current) => ({ ...current, unit_cost: value }))} required />
                  {isPurchaseCostCorrection && (
                    <Select
                      label="Payment method for cost correction"
                      value={editForm.payment_method}
                      onChange={(value) => setEditForm((current) => ({ ...current, payment_method: value }))}
                      options={[
                        { value: 'Cash', label: 'Cash' },
                        { value: 'Card', label: 'Bank / Card' },
                        { value: 'Momo-MTN', label: 'MTN' },
                        { value: 'Momo-Airtel', label: 'Airtel' },
                      ]}
                      required
                    />
                  )}
                  <Select
                    label="Storage location"
                    value={editForm.location_id}
                    disabled={editingItemHasStock}
                    onChange={(value) => setEditForm((current) => ({ ...current, location_id: value }))}
                    options={locations.map((location) => ({ value: String(location.id), label: location.name }))}
                    required
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={editSaving} className="rounded-lg bg-zinc-900 px-4 py-2.5 text-xs font-black uppercase tracking-widest text-white disabled:opacity-50">
                    {editSaving ? 'Saving…' : 'Save item changes'}
                  </button>
                  <button type="button" disabled={editSaving} onClick={() => { setEditingItem(null); setEditForm(null); }} className="rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-zinc-700 disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-xs">
                <thead className="bg-zinc-100 text-zinc-700">
                  <tr>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Item</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Qty</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Unit</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Value</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Status</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-zinc-500">Loading inventory…</td>
                    </tr>
                  ) : visibleItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-zinc-500">No inventory items found.</td>
                    </tr>
                  ) : (
                    paginatedItems.map((item) => (
                      <tr key={item.id} className="border-b border-zinc-100 align-top">
                        <td className="px-3 py-3">
                          <div className="font-bold text-zinc-800">{item.item_name}</div>
                          <div className="text-[10px] text-zinc-500">{item.location_name || 'Main Store'} · {item.station || 'KITCHEN'}</div>
                        </td>
                        <td className="px-3 py-3 font-semibold text-zinc-700">{Number(item.current_quantity || 0)} {item.unit || 'kg'}</td>
                        <td className="px-3 py-3 text-zinc-600">
                          <div>{item.unit || 'kg'}</div>
                          <div className="text-[10px] text-zinc-400">Purchase: {item.purchase_unit || item.unit || 'kg'} × {item.purchase_conversion_factor || 1}</div>
                        </td>
                        <td className="px-3 py-3 font-bold text-zinc-800">{currency(item.inventory_value || 0)}</td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2 py-1 text-[9px] font-black uppercase tracking-widest ${
                            item.stock_status === 'OUT OF STOCK' ? 'bg-rose-100 text-rose-700' : item.stock_status === 'LOW STOCK' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'
                          }`}>
                            {item.stock_status || 'IN STOCK'}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            onClick={() => startEditingItem(item)}
                            aria-label={`Edit inventory item ${item.item_name}`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-900 hover:bg-amber-100"
                          >
                            <Pencil size={14} />
                            <span>Edit</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination
              page={currentPage}
              pageSize={pageSize}
              totalRecords={visibleItems.length}
              onPageChange={setPage}
              onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            />
          </div>
          </>}

          {showPurchaseForm && <>
          <div className="space-y-6 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-amber-100 p-2 text-amber-700"><Plus size={18} /></div>
                <div>
                  <p className="text-[10px] font-black uppercase tracking-[0.25em] text-zinc-500">Goods received</p>
                  <h2 className="text-lg font-black uppercase tracking-tight">New Purchase</h2>
                </div>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <Input label="Item name" value={form.item_name} onChange={(value) => setForm((current) => ({ ...current, item_name: value }))} required />
              <Input
                label="Transaction date"
                type="date"
                value={form.transaction_date}
                max={new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date())}
                onChange={(value) => setForm((current) => ({ ...current, transaction_date: value }))}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input label="Quantity" type="number" min="0.001" value={form.quantity} onChange={(value) => setForm((current) => ({ ...current, quantity: value }))} required />
                <Select label="Stock unit" value={form.unit} onChange={(value) => setForm((current) => {
                  const factor = defaultPurchaseConversionFactor(value, current.purchase_unit);
                  return { ...current, unit: value, purchase_unit: factor === '' ? value : current.purchase_unit, purchase_conversion_factor: factor === '' ? '1' : String(factor) };
                })} options={inventoryUnitsForStation(form.station)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input label="Unit cost per purchase unit (UGX)" type="number" min="0.01" value={form.unit_cost} onChange={(value) => setForm((current) => ({ ...current, unit_cost: value }))} required />
                <Input label="Min stock" type="number" value={form.minimum_stock_level} onChange={(value) => setForm((current) => ({ ...current, minimum_stock_level: value }))} />
              </div>
              <Input label="Supplier" value={form.supplier_name} onChange={(value) => setForm((current) => ({ ...current, supplier_name: value }))} />
              <Select
                label="Payment method"
                value={form.payment_method}
                onChange={(value) => setForm((current) => ({ ...current, payment_method: value }))}
                options={['Cash', 'Card', 'Bank', 'MTN Mobile Money', 'Airtel Money', 'Supplier Credit'].map((value) => ({ value, label: value }))}
              />
              <Input
                label="Late-entry reason (required for a closed day)"
                value={form.late_entry_reason}
                onChange={(value) => setForm((current) => ({ ...current, late_entry_reason: value }))}
              />
              <label className="flex items-center gap-2 text-xs font-bold text-zinc-700">
                <input
                  type="checkbox"
                  checked={form.late_entry_approved}
                  onChange={(event) => setForm((current) => ({ ...current, late_entry_approved: event.target.checked }))}
                />
                Manager/director closed-day approval granted
              </label>
              <div className="grid grid-cols-2 gap-3">
                <Select label="Location" value={form.location_name} onChange={(value) => setForm((current) => ({ ...current, location_name: value }))} options={['MAIN STORE', 'KITCHEN', 'BAR', 'BARISTA']} />
                <Select label="Station" value={form.station} onChange={(value) => setForm((current) => {
                  const allowed = inventoryUnitsForStation(value);
                  const unit = allowed.includes(current.unit) ? current.unit : allowed[0];
                  const purchaseUnit = allowed.includes(current.purchase_unit) ? current.purchase_unit : unit;
                  const factor = defaultPurchaseConversionFactor(unit, purchaseUnit);
                  return { ...current, station: value, unit, purchase_unit: purchaseUnit, purchase_conversion_factor: factor === '' ? '1' : String(factor) };
                })} options={['KITCHEN', 'BAR', 'BARISTA']} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Select label="Purchase unit" value={form.purchase_unit} onChange={(value) => setForm((current) => ({
                  ...current,
                  purchase_unit: value,
                  purchase_conversion_factor: String(defaultPurchaseConversionFactor(current.unit, value)),
                }))} options={inventoryUnitsForStation(form.station)} />
                <Input label={`Stock units per ${form.purchase_unit}`} type="number" value={form.purchase_conversion_factor} onChange={(value) => setForm((current) => ({ ...current, purchase_conversion_factor: value }))} />
              </div>
              <button
                type="submit"
                disabled={saving || !form.item_name || !Number(form.quantity)}
                className="w-full rounded-xl bg-zinc-900 px-4 py-3 text-xs font-black uppercase tracking-[0.25em] text-white disabled:cursor-not-allowed disabled:bg-zinc-300"
              >
                {saving ? 'Recording Purchase...' : 'Record Purchase'}
              </button>
            </form>

            <div className="rounded-2xl border border-dashed border-zinc-300 bg-zinc-50 p-4">
              <div className="mb-3 flex items-center gap-2 text-zinc-700">
                <ArrowRightLeft size={16} />
                <p className="text-[10px] font-black uppercase tracking-[0.2em]">Operational summary</p>
              </div>
              <div className="space-y-2 text-xs">
                <SummaryRow label="Low stock items" value={String(lowStockItems.length)} />
                <SummaryRow label="Out of stock" value={String(stats.out_of_stock_items)} />
                <SummaryRow label="Consumption" value={currency(stats.total_consumption)} />
                <SummaryRow label="Waste" value={currency(stats.total_waste)} />
              </div>
            </div>
          </div>
          </>}

        </div>
        )}

        {showPurchaseForm && (
          <section className="mt-6 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-black uppercase tracking-tight">Purchase Receipt History</h2>
                <p className="mt-1 text-xs text-zinc-500">Only purchases recorded in Inventory Management appear here. Current stock is listed above and does not create receipt history. Search receipts or items, then use Edit on a line.</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="relative block w-full sm:w-72">
                  <span className="sr-only">Search recorded purchases</span>
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="search"
                    value={purchaseSearch}
                    onChange={(event) => setPurchaseSearch(event.target.value)}
                    placeholder="Item, supplier, receipt, date..."
                    className="w-full rounded-lg border border-zinc-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                </label>
                <span className="rounded-full bg-zinc-100 px-2 py-1 text-[9px] font-black uppercase tracking-widest text-zinc-600">
                  {filteredDashboardPurchaseLines.length} / {dashboardPurchaseLines.length} items
                </span>
              </div>
            </div>
            {relatedDataError && <p role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{relatedDataError}</p>}
            <div className="max-h-[28rem] overflow-auto">
              <table className="min-w-full text-left text-xs">
                <thead className="sticky top-0 bg-zinc-100 text-zinc-700">
                  <tr>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Date</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Receipt</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Supplier</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Item</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Quantity</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Line value</th>
                    <th className="px-3 py-2 font-black uppercase tracking-wide">Edit</th>
                  </tr>
                </thead>
                <tbody>
                  {relatedData.purchases === undefined ? (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-zinc-500">Loading purchases…</td></tr>
                  ) : filteredDashboardPurchaseLines.length === 0 ? (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-zinc-500">
                      {relatedDataError
                        ? 'Purchase records could not be loaded.'
                        : purchaseSearch.trim()
                          ? 'No purchases match your search.'
                          : relatedData.purchases.length === 0
                            ? 'No inventory purchase receipts found. This list only includes purchases recorded in Inventory Management; current stock alone does not create purchase history.'
                            : 'Receipts were found, but they contain no inventory item lines.'}
                    </td></tr>
                  ) : filteredDashboardPurchaseLines.map(({ purchase, item }) => (
                    <tr key={`${purchase.id}-${item.id}`} className="border-b border-zinc-100 align-top">
                      <td className="px-3 py-3">{purchase.business_date || '—'}</td>
                      <td className="px-3 py-3">{purchase.receipt_number || `#${purchase.id}`}</td>
                      <td className="px-3 py-3">{purchase.supplier_name || '—'}</td>
                      <td className="px-3 py-3 font-semibold">{item.item_name || '—'}</td>
                      <td className="px-3 py-3">{item.quantity} {item.unit}</td>
                      <td className="px-3 py-3 font-bold">{currency(item.total_cost || 0)}</td>
                      <td className="px-3 py-3">
                        {purchase.is_reversed ? (
                          <span className="text-[10px] font-bold uppercase text-zinc-400">Reversed</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => navigate('/accountant/inventory/purchases', {
                              state: { editPurchase: { receiptId: purchase.id, receiptItemId: item.id } },
                            })}
                            aria-label={`Edit ${item.item_name} on receipt ${purchase.receipt_number || purchase.id}`}
                            title="Edit this purchased item"
                            className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-900 hover:bg-amber-100"
                          >
                            <Pencil size={14} />
                            <span>Edit</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

      </div>
    </div>
  );
}

function StatCard({ icon, label, value, accent }) {
  const colors = {
    amber: 'bg-amber-100 text-amber-700',
    slate: 'bg-slate-100 text-slate-700',
    rose: 'bg-rose-100 text-rose-700',
    emerald: 'bg-emerald-100 text-emerald-700',
  };

  return (
    <div className="min-w-0 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500">{label}</p>
        <div className={`shrink-0 rounded-xl p-2 ${colors[accent] || colors.amber}`}>{icon}</div>
      </div>
      <p className="mt-2 min-w-0 text-2xl font-black leading-tight tracking-tight text-zinc-900 [overflow-wrap:anywhere]">{value}</p>
    </div>
  );
}

function SummaryRow({ label, value }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-white px-2 py-2 text-zinc-700">
      <span>{label}</span>
      <span className="font-bold text-zinc-900">{value}</span>
    </div>
  );
}

function Input({ label, value, onChange, type = 'text', min, max, step, required = false }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[9px] font-black uppercase tracking-[0.18em] text-zinc-500">{label}</span>
      <input
        type={type}
        min={min}
        max={max}
        step={step || (type === 'number' ? 'any' : undefined)}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm text-zinc-800 outline-none ring-0 transition focus:border-zinc-500"
      />
    </label>
  );
}

function Select({ label, value, onChange, options = [], required = false, disabled = false }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[9px] font-black uppercase tracking-[0.18em] text-zinc-500">{label}</span>
      <select
        value={value}
        required={required}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm text-zinc-800 outline-none transition focus:border-zinc-500 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {options.map((option) => {
          const optionValue = typeof option === 'string' ? option : option.value;
          const optionLabel = typeof option === 'string' ? option : option.label;
          return <option key={optionValue} value={optionValue}>{optionLabel}</option>;
        })}
      </select>
    </label>
  );
}
