import React, { useEffect, useState } from 'react'
import Sidebar from '../../content-creator/components/Sidebar'
import { useData } from "../../../customer/components/context/DataContext";
import { Plus, Utensils, Edit2, Trash2, X, CheckCircle2, AlertCircle, ImageIcon, Coffee, Wine, Sparkles, Loader2, Search } from 'lucide-react'
import { getImageSrc } from "../../../utils/imageHelper";
import API_URL from "../../../config/api";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import { parseBottleVolumeMl } from "../../drinkServing.js";

const formatUGX = (amount) =>
  `UGX ${Number(amount || 0).toLocaleString('en-UG')}`

function getInventoryReviewMessage(item) {
  const isDrink = String(item.category || '').trim().toLowerCase() === 'drinks & cocktails'
    || ['bar', 'barman', 'barista'].includes(String(item.station || '').trim().toLowerCase());
  if (!isDrink) return '';
  if (item.inventory_match_status === 'INVALID_MAPPING') {
    return 'This menu item has conflicting inventory IDs. Select one inventory item for the bottle, shot, and glass.';
  }
  if (item.inventory_match_status === 'MISSING') {
    return 'No active inventory item is linked by ID. Edit this menu item and select its inventory product.';
  }
  return '';
}

function dateTimeLocalValue(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function dateTimeRequestValue(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function currentKampalaDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kampala',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function menuAuthHeaders() {
  try {
    const user = JSON.parse(localStorage.getItem('kurax_user') || localStorage.getItem('user') || 'null');
    return user?.token ? { Authorization: `Bearer ${user.token}` } : {};
  } catch {
    return {};
  }
}

function InventoryItemAutocomplete({ label, items, value, onChange, disabled }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const selected = items.find(item => String(item.id) === String(value));
  const filteredItems = items.filter(item =>
    String(item.item_name || '').toLowerCase().includes(query.trim().toLowerCase())
  );

  useEffect(() => {
    if (selected) setQuery(selected.item_name);
  }, [selected?.id, selected?.item_name]);

  return (
    <div className="relative space-y-1.5">
      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">{label}</label>
      <input
        type="search"
        value={query}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onChange={event => {
          setQuery(event.target.value);
          onChange('');
          setOpen(true);
        }}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        placeholder="Search Bar inventory..."
        autoComplete="off"
        className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900 disabled:bg-gray-100"
      />
      {open && !disabled && (
        <div className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
          {filteredItems.length ? filteredItems.map(item => (
            <button
              key={item.id}
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                onChange(String(item.id));
                setQuery(item.item_name);
                setOpen(false);
              }}
              className="block w-full px-3 py-2 text-left text-sm text-gray-800 hover:bg-yellow-50"
            >
              {item.item_name} · {item.unit || 'unit'} · {Number(item.current_quantity || 0)} on hand
              {parseBottleVolumeMl(item) > 0 ? ` · ${parseBottleVolumeMl(item)} ml bottle` : ''}
            </button>
          )) : (
            <p className="px-3 py-2 text-sm text-gray-500">No matching bottles found</p>
          )}
        </div>
      )}
    </div>
  );
}

const CATEGORIES = ["Fast Foods", "Local Foods", "Drinks & Cocktails", "Pastries"];
const isPastryCategory = category => ['pastry', 'pastries'].includes(String(category || '').trim().toLowerCase());

// Station routing options
const STATIONS = [
  { id: 'Kitchen', label: 'Kitchen', icon: <Utensils className="w-3 h-3" /> },
  { id: 'Barista', label: 'Barista', icon: <Coffee className="w-3 h-3" /> },
  { id: 'Barman', label: 'Bar', icon: <Wine className="w-3 h-3" /> }
];

export default function Menus() {
  const { menus, setMenus } = useData()
  const [formVisible, setFormVisible] = useState(false)
  const [editingMenu, setEditingMenu] = useState(null)
  const [imagePreview, setImagePreview] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const { theme } = useTheme();
  const normalizedSearch = searchTerm.trim().toLowerCase();
  const menuItems = (menus || []).filter(item => {
    if (item.type === 'combo') return false;
    if (!normalizedSearch) return true;
    return [item.name, item.description, item.category, item.station]
      .some(value => String(value || '').toLowerCase().includes(normalizedSearch));
  });

  // 👇 New states for visual feedback
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSyncingEfris, setIsSyncingEfris] = useState(false)
  const [stockInMenu, setStockInMenu] = useState(null)
  const [stockInForm, setStockInForm] = useState({ quantity: '', unitPrice: '', stockInDate: currentKampalaDate(), remarks: '' })
  const [isStockingIn, setIsStockingIn] = useState(false)
  const [statusMessage, setStatusMessage] = useState({ text: '', type: '' }) // type: 'success' | 'error'
  const [inventoryItems, setInventoryItems] = useState([]);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [inventoryError, setInventoryError] = useState('');

  const [formData, setFormData] = useState({
    name: '',
    description: '',
    price: '',
    promotion_enabled: false,
    promotion_discount_type: 'percentage',
    promotion_discount_value: '',
    promotion_starts_at: '',
    promotion_ends_at: '',
    website_extra_fee: '0',
    category: 'Fast Foods',
    station: 'Kitchen',
    inventory_item_id: '',
    bottle_volume_ml: '',
    shot_inventory_item_id: '',
    shot_volume_ml: '',
    shot_price: '',
    wine_inventory_item_id: '',
    wine_glass_volume_ml: '',
    wine_glass_price: '',
    efris_goods_code: '',
    efris_commodity_category_code: '',
    efris_measure_unit: '',
    efris_tax_category: '',
    efris_tax_rate: '',
    image_file: null,
    published: false,
    website_published: false
  })

  useEffect(() => {
    if (!formVisible) return undefined;
    const controller = new AbortController();
    setInventoryLoading(true);
    setInventoryError('');
    fetch(`${API_URL}/api/inventory/items`, {
      headers: menuAuthHeaders(),
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) throw new Error('Could not load Bar inventory bottles.');
        return response.json();
      })
      .then(items => {
        const uniqueItems = new Map();
        (Array.isArray(items) ? items : []).forEach(item => {
          if (item?.id != null && !uniqueItems.has(String(item.id))) {
            uniqueItems.set(String(item.id), item);
          }
        });
        setInventoryItems([...uniqueItems.values()]);
      })
      .catch(error => {
        if (error.name !== 'AbortError') setInventoryError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setInventoryLoading(false);
      });
    return () => controller.abort();
  }, [formVisible]);

  useEffect(() => {
    if (!formVisible || !formData.inventory_item_id || formData.bottle_volume_ml) return;
    const inventoryItem = inventoryItems.find(item => String(item.id) === String(formData.inventory_item_id));
    const bottleVolumeMl = inventoryItem ? parseBottleVolumeMl(inventoryItem) : 0;
    if (bottleVolumeMl > 0) {
      setFormData(previous => previous.bottle_volume_ml
        ? previous
        : { ...previous, bottle_volume_ml: String(bottleVolumeMl) });
    }
  }, [formVisible, formData.inventory_item_id, formData.bottle_volume_ml, inventoryItems]);

  const handleChange = (e) => {
    const { name, value, type, checked, files } = e.target
    if (type === 'file') {
      setFormData(prev => ({ ...prev, image_file: files[0] || null }))
    } else if (name === 'price') {
      const cleanValue = value.replace(/\D/g, '')
      setFormData(prev => ({ ...prev, [name]: cleanValue }))
    } else if (name === 'category') {
      setFormData(prev => ({
        ...prev,
        category: value,
        ...(isPastryCategory(value) ? { station: 'Kitchen' } : {}),
      }))
    } else {
      setFormData(prev => ({
        ...prev,
        [name]: type === 'checkbox' ? checked : value
      }))
    }
  }

  const handleInventoryMappingChange = (inventoryItemId) => {
    const inventoryItem = inventoryItems.find(item => String(item.id) === String(inventoryItemId));
    setFormData(previous => ({
      ...previous,
      inventory_item_id: inventoryItemId,
      bottle_volume_ml: inventoryItem
        ? String(
          parseBottleVolumeMl(inventoryItem)
          || (String(previous.inventory_item_id) === String(inventoryItemId) ? previous.bottle_volume_ml : '')
          || ''
        )
        : '',
      shot_inventory_item_id: inventoryItemId,
      wine_inventory_item_id: inventoryItemId,
    }));
  };

  useEffect(() => {
    if (!formData.image_file) {
      setImagePreview(formData.current_image_url ? getImageSrc(formData.current_image_url) : '')
      return undefined
    }

    const previewUrl = URL.createObjectURL(formData.image_file)
    setImagePreview(previewUrl)
    return () => URL.revokeObjectURL(previewUrl)
  }, [formData.image_file, formData.current_image_url])

  const resetForm = () => {
    setFormVisible(false);
    setEditingMenu(null);
    setFormData({
      name: '',
      description: '',
      price: '',
      promotion_enabled: false,
      promotion_discount_type: 'percentage',
      promotion_discount_value: '',
      promotion_starts_at: '',
      promotion_ends_at: '',
      website_extra_fee: '0',
      category: 'Fast Foods',
      station: 'Kitchen',
      inventory_item_id: '',
      bottle_volume_ml: '',
      shot_inventory_item_id: '',
      shot_volume_ml: '',
      shot_price: '',
      wine_inventory_item_id: '',
      wine_glass_volume_ml: '',
      wine_glass_price: '',
      efris_goods_code: '',
      efris_commodity_category_code: '',
      efris_measure_unit: '',
      efris_tax_category: '',
      efris_tax_rate: '',
      image_file: null,
      published: false,
      current_image_url: '',
      website_published: false
    });
  };

  const clearStatusMessage = () => {
    setTimeout(() => setStatusMessage({ text: '', type: '' }), 3000)
  }

  const handleSubmit = async (e) => {
    e.preventDefault();

    setIsSubmitting(true)
    setStatusMessage({ text: '', type: '' })

    const data = new FormData();
    data.append('name', formData.name);
    data.append('description', formData.description);
    data.append('price', Number(formData.price));
    data.append('promotion_enabled', formData.promotion_enabled);
    data.append('promotion_discount_type', formData.promotion_discount_type);
    data.append('promotion_discount_value', Number(formData.promotion_discount_value || 0));
    data.append('promotion_starts_at', dateTimeRequestValue(formData.promotion_starts_at));
    data.append('promotion_ends_at', dateTimeRequestValue(formData.promotion_ends_at));
    data.append('website_extra_fee', Number(formData.website_extra_fee || 0));
    data.append('category', formData.category);
    data.append('station', formData.station);
    data.append('inventory_item_id', formData.inventory_item_id);
    data.append('bottle_volume_ml', formData.bottle_volume_ml);
    data.append('shot_inventory_item_id', formData.shot_volume_ml || formData.shot_price ? formData.inventory_item_id : '');
    data.append('shot_volume_ml', formData.shot_volume_ml);
    data.append('shot_price', formData.shot_price);
    data.append('wine_inventory_item_id', formData.wine_glass_volume_ml || formData.wine_glass_price ? formData.inventory_item_id : '');
    data.append('wine_glass_volume_ml', formData.wine_glass_volume_ml);
    data.append('wine_glass_price', formData.wine_glass_price);
    data.append('efris_goods_code', formData.efris_goods_code);
    data.append('efris_commodity_category_code', formData.efris_commodity_category_code);
    data.append('efris_measure_unit', formData.efris_measure_unit);
    data.append('efris_tax_category', formData.efris_tax_category);
    data.append('efris_tax_rate', formData.efris_tax_rate);
    data.append('published', formData.published);
    data.append('website_published', formData.website_published);
    data.append('image_url', formData.current_image_url || '');

    if (formData.image_file) {
      data.append('image', formData.image_file);
    }

    try {
      const url = editingMenu
        ? `${API_URL}/api/menus/${editingMenu.id}`
        : `${API_URL}/api/menus`;

      const response = await fetch(url, {
        method: editingMenu ? 'PUT' : 'POST',
        headers: menuAuthHeaders(),
        body: data
      });

      if (response.ok) {
        const updatedItem = await response.json();
        if (editingMenu) {
          setMenus(prev => [updatedItem, ...prev.filter(m => m.id !== editingMenu.id)]);
          setStatusMessage({ text: 'Menu item updated successfully!', type: 'success' })
        } else {
          setMenus(prev => [...prev, updatedItem]);
          setStatusMessage({ text: 'New menu item added!', type: 'success' })
        }
        resetForm();
      } else {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to save menu item');
      }
    } catch (err) {
      console.error("Database sync failed:", err);
      setStatusMessage({ text: err.message || 'Something went wrong. Please try again.', type: 'error' })
    } finally {
      setIsSubmitting(false)
      clearStatusMessage()
    }
  };

  const handleEdit = (menu) => {
    const mappedInventoryItemId = menu.inventory_item_id
      || menu.shot_inventory_item_id
      || menu.wine_inventory_item_id
      || '';
    const selectedInventoryItem = inventoryItems.find(item => String(item.id) === String(mappedInventoryItemId));
    setEditingMenu(menu);
    setFormData({
      name: menu.name,
      description: menu.description,
      price: menu.list_price ?? menu.price,
      promotion_enabled: menu.promotion_enabled === true,
      promotion_discount_type: menu.promotion_discount_type || 'percentage',
      promotion_discount_value: String(
        menu.promotion_discount_value ?? menu.promotion_discount_percent ?? ''
      ),
      promotion_starts_at: dateTimeLocalValue(menu.promotion_starts_at),
      promotion_ends_at: dateTimeLocalValue(menu.promotion_ends_at),
      website_extra_fee: String(menu.website_extra_fee || 0),
      category: isPastryCategory(menu.category) ? 'Pastries' : menu.category,
      station: isPastryCategory(menu.category) ? 'Kitchen' : menu.station,
      inventory_item_id: mappedInventoryItemId,
      bottle_volume_ml: String(menu.bottle_volume_ml || parseBottleVolumeMl(selectedInventoryItem) || ''),
      shot_inventory_item_id: mappedInventoryItemId,
      shot_volume_ml: menu.shot_volume_ml || '',
      shot_price: menu.shot_price || '',
      wine_inventory_item_id: mappedInventoryItemId,
      wine_glass_volume_ml: menu.wine_glass_volume_ml || '',
      wine_glass_price: menu.wine_glass_price || '',
      efris_goods_code: menu.efris_goods_code || '',
      efris_commodity_category_code: menu.efris_commodity_category_code || menu.efris_goods_category_id || '',
      efris_measure_unit: menu.efris_measure_unit || menu.efris_unit_of_measure || '',
      efris_tax_category: menu.efris_tax_category || menu.efris_tax_category_code || '',
      efris_tax_rate: menu.efris_tax_rate == null
        ? ''
        : String(Number(menu.efris_tax_rate) > 1 ? Number(menu.efris_tax_rate) : Number(menu.efris_tax_rate) * 100),
      published: menu.published,
      image_file: null,
      current_image_url: menu.image_url,
      website_published: menu.website_published === true
    });
    setFormVisible(true);
    document.getElementById('content-area')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const syncEfrisMenu = async () => {
    if (!window.confirm('Register or update active menu items with the EFRIS test sandbox?')) return;
    setIsSyncingEfris(true);
    setStatusMessage({ text: '', type: '' });
    try {
      const response = await fetch(`${API_URL}/api/efris/sync-menu`, {
        method: 'POST',
        headers: menuAuthHeaders(),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 207) {
        throw new Error(result.error || 'EFRIS menu sync failed.');
      }
      const syncedMenus = new Map((result.results || [])
        .filter(item => item.synced)
        .map(item => [Number(item.menuId), item]));
      setMenus(prev => prev.map(item => {
        const synced = syncedMenus.get(Number(item.id));
        return synced
          ? {
            ...item,
            efris_synced: true,
            efris_synced_at: new Date().toISOString(),
            efris_goods_code: synced.goodsCode,
            efris_goods_type_code: synced.goodsTypeCode,
            efris_measure_unit: synced.measureUnit,
          }
          : item;
      }));
      const failure = (result.results || []).find(item => !item.synced);
      setStatusMessage({
        text: `${result.synced || 0} menu item(s) synced to EFRIS test; ${result.failed || 0} failed.${failure ? ` ${failure.name}: ${failure.error}` : ''}`,
        type: result.failed ? 'error' : 'success',
      });
    } catch (error) {
      setStatusMessage({ text: error.message || 'EFRIS menu sync failed.', type: 'error' });
    } finally {
      setIsSyncingEfris(false);
      clearStatusMessage();
    }
  };

  const submitEfrisStockIn = async event => {
    event.preventDefault();
    if (!stockInMenu) return;
    const quantity = Number(stockInForm.quantity);
    const unitPrice = Number(stockInForm.unitPrice);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      setStatusMessage({ text: 'Enter a positive stock quantity and actual unit cost.', type: 'error' });
      return;
    }
    if (!window.confirm(`Add ${quantity} ${stockInMenu.name} to EFRIS test stock at UGX ${unitPrice.toLocaleString()} per unit? This posts stock to EFRIS and does not change local inventory.`)) {
      return;
    }

    setIsStockingIn(true);
    setStatusMessage({ text: '', type: '' });
    try {
      const response = await fetch(`${API_URL}/api/efris/stock-in/${stockInMenu.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...menuAuthHeaders() },
        body: JSON.stringify(stockInForm),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `EFRIS stock-in failed (${response.status}).`);
      setStatusMessage({
        text: `${result.quantity} ${result.name} stocked into EFRIS test under ${result.goodsCode}.`,
        type: 'success',
      });
      setStockInMenu(null);
      setStockInForm({ quantity: '', unitPrice: '', stockInDate: currentKampalaDate(), remarks: '' });
    } catch (error) {
      setStatusMessage({ text: error.message || 'EFRIS stock-in failed.', type: 'error' });
    } finally {
      setIsStockingIn(false);
      clearStatusMessage();
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure? This will remove the item for all waiters.')) return;
    try {
      const response = await fetch(`${API_URL}/api/menus/${id}`, { method: 'DELETE' });
      if (response.ok) {
        setMenus(prev => prev.filter(menu => menu.id !== id));
        setStatusMessage({ text: 'Item deleted successfully', type: 'success' })
        clearStatusMessage()
      }
    } catch (err) {
      console.error("Delete failed:", err);
      setStatusMessage({ text: 'Failed to delete item', type: 'error' })
      clearStatusMessage()
    }
  };

  const promotionValue = Number(formData.promotion_discount_value || 0);
  const basePrice = Number(formData.price || 0);
  const promotionDiscountAmount = formData.promotion_discount_type === 'fixed'
    ? promotionValue
    : basePrice * promotionValue / 100;
  const promotionPrice = Math.max(0, basePrice - promotionDiscountAmount);
  const promotionStatus = !formData.promotion_enabled
    ? 'Disabled'
    : !formData.promotion_starts_at || !formData.promotion_ends_at
      ? 'Add both dates to schedule'
      : Date.now() < new Date(formData.promotion_starts_at).getTime()
        ? 'Scheduled'
        : Date.now() > new Date(formData.promotion_ends_at).getTime()
          ? 'Expired'
          : 'Active now';

  return (
    <div className="flex h-screen w-full overflow-hidden bg-gray-50 font-[Outfit] text-gray-900">
      <Sidebar />

      <div id="content-area" className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <main className="w-full min-w-0 p-4 pb-24 pt-20 md:p-8 md:pb-24 lg:pt-8">
          {/* Status Toast / Banner */}
          {statusMessage.text && (
            <div className={`fixed top-20 right-4 z-50 flex items-center gap-2 p-3 rounded-xl shadow-lg animate-in slide-in-from-right-5 duration-300 ${
              statusMessage.type === 'success' ? 'bg-green-100 border border-green-300 text-green-800' : 'bg-red-100 border border-red-300 text-red-800'
            }`}>
              {statusMessage.type === 'success' ? <CheckCircle2 className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
              <span className="text-sm font-medium">{statusMessage.text}</span>
            </div>
          )}

          {stockInMenu && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
              <form
                role="dialog"
                aria-modal="true"
                aria-labelledby="efris-stock-in-title"
                onSubmit={submitEfrisStockIn}
                className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 id="efris-stock-in-title" className="text-lg font-black text-gray-900">Stock into EFRIS test</h2>
                    <p className="mt-1 text-sm text-gray-600">{stockInMenu.name} · {stockInMenu.efris_goods_code}</p>
                  </div>
                  <button type="button" onClick={() => setStockInMenu(null)} disabled={isStockingIn} aria-label="Close stock-in dialog" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 disabled:opacity-50">
                    <X size={18} />
                  </button>
                </div>
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  Enter the actual quantity and purchase cost. This adds stock to EFRIS test only; it does not change local inventory.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                    Quantity
                    <input
                      required
                      type="number"
                      min="0.001"
                      step="0.001"
                      value={stockInForm.quantity}
                      onChange={event => setStockInForm(previous => ({ ...previous, quantity: event.target.value }))}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                    />
                  </label>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                    Unit purchase cost (UGX)
                    <input
                      required
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={stockInForm.unitPrice}
                      onChange={event => setStockInForm(previous => ({ ...previous, unitPrice: event.target.value }))}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                    />
                  </label>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                    Stock-in date
                    <input
                      required
                      type="date"
                      max={currentKampalaDate()}
                      value={stockInForm.stockInDate}
                      onChange={event => setStockInForm(previous => ({ ...previous, stockInDate: event.target.value }))}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                    />
                  </label>
                  <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                    Notes (optional)
                    <input
                      type="text"
                      maxLength="200"
                      value={stockInForm.remarks}
                      onChange={event => setStockInForm(previous => ({ ...previous, remarks: event.target.value }))}
                      placeholder="Opening stock"
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                    />
                  </label>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setStockInMenu(null)} disabled={isStockingIn} className="rounded-xl px-4 py-2.5 text-sm font-bold text-gray-600 hover:bg-gray-100 disabled:opacity-50">Cancel</button>
                  <button type="submit" disabled={isStockingIn} className="inline-flex items-center gap-2 rounded-xl bg-yellow-500 px-5 py-2.5 text-sm font-black text-black hover:bg-yellow-600 disabled:opacity-60">
                    {isStockingIn && <Loader2 size={15} className="animate-spin" />}
                    {isStockingIn ? 'Stocking...' : 'Add EFRIS Stock'}
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
            <div>
              <h1 className="text-2xl md:text-3xl font-bold text-gray-900 tracking-tight">Menus</h1>
              <p className="text-gray-500 text-xs md:text-sm mt-1">Design and route your menu items to the correct stations.</p>
            </div>

            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={event => setSearchTerm(event.target.value)}
                  placeholder="Search menu items..."
                  aria-label="Search menu items"
                  className="w-full rounded-xl border border-gray-200 bg-white py-3 pl-10 pr-4 text-sm text-gray-900 outline-none focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30"
                />
              </div>
              <button
                type="button"
                onClick={syncEfrisMenu}
                disabled={isSyncingEfris}
                className="flex items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSyncingEfris ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {isSyncingEfris ? 'Syncing EFRIS...' : 'Sync EFRIS Test Menu'}
              </button>
              {!formVisible && (
                <button
                  onClick={() => setFormVisible(true)}
                  className="flex items-center justify-center gap-2 px-6 py-3 bg-yellow-500 text-black font-bold rounded-xl hover:bg-yellow-600 transition shadow-md active:scale-95"
                >
                  <Plus className="w-5 h-5" />
                  Add Menu
                </button>
              )}
            </div>
          </div>

          {formVisible && (
            <div className="mb-10 bg-white border border-gray-200 p-5 md:p-8 rounded-2xl shadow-sm animate-in fade-in zoom-in duration-300">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-lg md:text-xl font-bold text-gray-900">
                  {editingMenu ? 'Edit Menu' : 'Create New Menu'}
                </h2>
                <button onClick={resetForm} className="p-2 text-gray-400 hover:text-gray-700 transition-colors">
                  <X className="w-6 h-6" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Menu Name</label>
                    <input
                      type="text"
                      name="name"
                      value={formData.name}
                      onChange={handleChange}
                      required
                      className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900"
                    />
                    {formData.category === 'Drinks & Cocktails' && (
                      <p className="text-xs text-gray-500">
                        Link the sellable menu item to its inventory product by selecting that product below. The names do not need to match.
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Category</label>
                    <select
                      name="category"
                      value={formData.category}
                      onChange={handleChange}
                      required
                      className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900 appearance-none cursor-pointer"
                    >
                      {CATEGORIES.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Order Routing (Station Tag)</label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {STATIONS.map(station => (
                        <button
                          key={station.id}
                          type="button"
                          onClick={() => setFormData(prev => ({ ...prev, station: station.id }))}
                          disabled={isPastryCategory(formData.category) && station.id !== 'Kitchen'}
                          className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[10px] font-bold uppercase transition-all border ${
                            formData.station === station.id
                              ? 'bg-yellow-500 text-black border-yellow-500'
                              : 'bg-gray-100 text-gray-500 border-gray-200 hover:border-yellow-300 hover:bg-yellow-50'
                          } ${isPastryCategory(formData.category) && station.id !== 'Kitchen' ? 'cursor-not-allowed opacity-50' : ''}`}
                        >
                          {station.icon} {station.label}
                        </button>
                      ))}
                    </div>
                    {isPastryCategory(formData.category) && (
                      <p className="mt-2 text-xs text-gray-500">
                        Pastries are sent to the kitchen after the cashier confirms the website order payment.
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Price (UGX)</label>
                    <input
                      type="text"
                      name="price"
                      value={formData.price}
                      onChange={handleChange}
                      required
                      className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900"
                    />
                  </div>
                </div>

                {formData.category === 'Drinks & Cocktails' && (
                  <section className="space-y-4 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4">
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-indigo-900">Inventory Mapping</h3>
                      <p className="mt-1 text-[11px] text-indigo-800">
                        Select the physical stock item by its inventory record. Bottle, shot, and glass sales use this same ID. Multiple menu items may share it.
                      </p>
                    </div>
                    {inventoryError && <p role="alert" className="text-xs text-red-700">{inventoryError}</p>}
                    {inventoryLoading && <p className="text-xs text-gray-500">Loading active inventory items...</p>}
                    <div className="grid gap-3 md:grid-cols-2">
                      <InventoryItemAutocomplete
                        label="Select inventory item"
                        items={inventoryItems}
                        value={formData.inventory_item_id}
                        disabled={inventoryLoading}
                        onChange={handleInventoryMappingChange}
                      />
                      <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                        Bottle capacity (ML)
                        <input
                          type="number"
                          name="bottle_volume_ml"
                          min="0.001"
                          step="0.001"
                          value={formData.bottle_volume_ml}
                          onChange={handleChange}
                          placeholder="e.g. 1000"
                          className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-indigo-800">
                      {formData.inventory_item_id
                        ? (() => {
                          const selected = inventoryItems.find(item => String(item.id) === String(formData.inventory_item_id));
                          return selected
                            ? `Linked to ${selected.item_name} (ID ${selected.id}) · stock unit ${selected.unit} · ${Number(selected.current_quantity || 0)} on hand.`
                            : `Inventory ID ${formData.inventory_item_id} is not available; select an active item.`;
                        })()
                        : 'Select a product here to track bottle stock or configure pour variations. Cocktail recipes can continue using their recipe ingredient mappings.'}
                    </p>
                  </section>
                )}

                <section className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-emerald-900">EFRIS Test Mapping</h3>
                    <p className="mt-1 text-[11px] text-emerald-800">
                      Leave fields blank to use the configured sandbox defaults when the menu is synced.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Goods code
                      <input
                        type="text"
                        name="efris_goods_code"
                        maxLength="50"
                        value={formData.efris_goods_code}
                        onChange={handleChange}
                        placeholder="Auto-generated"
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Commodity category (8 digits)
                      <input
                        type="text"
                        name="efris_commodity_category_code"
                        inputMode="numeric"
                        maxLength="8"
                        value={formData.efris_commodity_category_code}
                        onChange={handleChange}
                        placeholder={formData.category === 'Drinks & Cocktails' ? '50202300' : '90101501'}
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Measure unit (3 digits)
                      <input
                        type="text"
                        name="efris_measure_unit"
                        inputMode="numeric"
                        maxLength="3"
                        value={formData.efris_measure_unit}
                        onChange={handleChange}
                        placeholder="101"
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Tax category code
                      <input
                        type="text"
                        name="efris_tax_category"
                        inputMode="numeric"
                        maxLength="2"
                        value={formData.efris_tax_category}
                        onChange={handleChange}
                        placeholder="01"
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Tax rate (%)
                      <input
                        type="number"
                        name="efris_tax_rate"
                        min="0"
                        max="100"
                        step="0.01"
                        value={formData.efris_tax_rate}
                        onChange={handleChange}
                        placeholder="18"
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                  </div>
                </section>

                <section className="space-y-4 rounded-2xl border border-blue-200 bg-blue-50/60 p-4">
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-blue-900">Shot Configuration</h3>
                    <p className="mt-1 text-[11px] text-blue-800">Configure the shot volume and selling price. It uses the inventory item selected above.</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Shot Volume (ML)
                      <input
                        type="number"
                        name="shot_volume_ml"
                        min="0.001"
                        step="0.001"
                        value={formData.shot_volume_ml}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Shot Selling Price (UGX)
                      <input
                        type="number"
                        name="shot_price"
                        min="1"
                        step="1"
                        value={formData.shot_price}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                  </div>
                </section>

                <section className="space-y-4 rounded-2xl border border-purple-200 bg-purple-50/60 p-4">
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-purple-900">Wine-by-the-Glass Configuration</h3>
                    <p className="mt-1 text-[11px] text-purple-800">Configure the glass volume and selling price. It uses the inventory item selected above.</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Glass Volume (ML)
                      <input
                        type="number"
                        name="wine_glass_volume_ml"
                        min="0.001"
                        step="0.001"
                        value={formData.wine_glass_volume_ml}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                    <label className="space-y-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Glass Selling Price (UGX)
                      <input
                        type="number"
                        name="wine_glass_price"
                        min="1"
                        step="1"
                        value={formData.wine_glass_price}
                        onChange={handleChange}
                        className="w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900"
                      />
                    </label>
                  </div>
                </section>

                <section className="space-y-4 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="promotion_enabled"
                      checked={formData.promotion_enabled}
                      onChange={handleChange}
                      className="mt-0.5 h-4 w-4 accent-amber-500"
                    />
                    <span>
                      <span className="block text-xs font-black uppercase tracking-widest text-amber-900">Enable promotional discount</span>
                      <span className="mt-1 block text-[11px] text-amber-800">New orders use the promotional price only during its scheduled dates. Existing orders keep their saved prices.</span>
                    </span>
                  </label>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Discount type
                      <select
                        name="promotion_discount_type"
                        value={formData.promotion_discount_type}
                        onChange={handleChange}
                        disabled={!formData.promotion_enabled}
                        className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900 disabled:bg-gray-100"
                      >
                        <option value="percentage">Percentage (%)</option>
                        <option value="fixed">Fixed amount (UGX)</option>
                      </select>
                    </label>
                    <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Discount value
                      <input
                        type="number"
                        name="promotion_discount_value"
                        min="0"
                        max={formData.promotion_discount_type === 'percentage' ? '100' : undefined}
                        step="0.01"
                        value={formData.promotion_discount_value}
                        onChange={handleChange}
                        disabled={!formData.promotion_enabled}
                        className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900 disabled:bg-gray-100"
                      />
                    </label>
                    <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Starts
                      <input
                        type="datetime-local"
                        name="promotion_starts_at"
                        value={formData.promotion_starts_at}
                        onChange={handleChange}
                        disabled={!formData.promotion_enabled}
                        className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900 disabled:bg-gray-100"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="text-[10px] font-bold uppercase tracking-widest text-gray-600">
                      Ends
                      <input
                        type="datetime-local"
                        name="promotion_ends_at"
                        value={formData.promotion_ends_at}
                        onChange={handleChange}
                        disabled={!formData.promotion_enabled}
                        className="mt-1 w-full rounded-xl border border-gray-300 bg-white p-3 text-sm text-gray-900 disabled:bg-gray-100"
                      />
                    </label>
                    <div className="sm:col-span-2 self-end rounded-xl bg-white px-3 py-3 text-xs text-gray-700">
                      Original: <s>{formatUGX(basePrice)}</s> · Discount: {formatUGX(formData.promotion_enabled ? promotionDiscountAmount : 0)} ·
                      <strong className="ml-1 text-amber-800">Promotional price: {formatUGX(formData.promotion_enabled ? promotionPrice : basePrice)}</strong>
                      <span className="ml-2 text-[10px] text-gray-500">{promotionStatus}</span>
                    </div>
                  </div>
                </section>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Description</label>
                  <textarea
                    name="description"
                    rows="2"
                    value={formData.description}
                    onChange={handleChange}
                    className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900"
                  />
                </div>

                <div className="flex flex-col space-y-6 pt-2">
                  <div className="flex items-center gap-4">
                    <div className="relative flex-1 sm:flex-none">
                      <input type="file" accept="image/*" onChange={handleChange} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10" />
                      <div className="bg-gray-100 border border-gray-200 px-4 py-3 rounded-xl text-xs font-bold text-gray-600 flex items-center justify-center gap-2 hover:bg-gray-200 transition">
                        <ImageIcon className="w-4 h-4 text-yellow-600" />
                        {formData.image_file ? 'Change Image' : 'Upload Image'}
                      </div>
                    </div>
                    {imagePreview && (
                      <button
                        type="button"
                        onClick={() => setPreviewOpen(true)}
                        className="relative w-24 h-16 rounded-xl overflow-hidden border border-gray-200 bg-gray-100 shrink-0 shadow-sm hover:shadow-md transition"
                      >
                        <img src={imagePreview} alt="Menu preview" className="w-full h-full object-cover" />
                        <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[8px] text-center py-0.5 uppercase tracking-wide">Preview</span>
                      </button>
                    )}
                  </div>
                </div>

                {previewOpen && imagePreview && (
                  <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={() => setPreviewOpen(false)}>
                    <div className="relative w-full max-w-4xl max-h-[90vh] rounded-2xl overflow-hidden bg-white shadow-2xl border border-white/10" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setPreviewOpen(false)}
                        className="absolute top-3 right-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                      >
                        <X className="w-4 h-4" />
                      </button>
                      <img src={imagePreview} alt="Full menu preview" className="w-full max-h-[90vh] object-contain bg-gray-100" />
                    </div>
                  </div>
                )}

                  <div className="border-t border-gray-200 pt-6 space-y-5">
                    <div className="flex flex-col gap-4 sm:flex-row sm:gap-8">
                      <label className="flex items-center space-x-3 cursor-pointer group">
                        <input type="checkbox" name="published" checked={formData.published} onChange={handleChange} className="w-5 h-5 accent-yellow-500 rounded" />
                        <span className="text-gray-700 text-sm font-medium">Publish menu to staff</span>
                      </label>
                      <label className="flex items-center space-x-3 cursor-pointer group">
                        <input type="checkbox" name="website_published" checked={formData.website_published} onChange={handleChange} className="w-5 h-5 accent-yellow-500 rounded" />
                        <span className="text-gray-700 text-sm font-medium">Publish menu to website</span>
                      </label>
                    </div>
                    {formData.website_published && (
                      <div className="max-w-sm space-y-1.5">
                        <label htmlFor="menu-website-extra-fee" className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Website price addition (UGX)</label>
                        <input
                          id="menu-website-extra-fee"
                          type="number"
                          name="website_extra_fee"
                          min="0"
                          step="1"
                          value={formData.website_extra_fee}
                          onChange={handleChange}
                          className="w-full bg-white border border-gray-300 p-3 rounded-xl focus:border-yellow-500 focus:ring-1 focus:ring-yellow-500/30 outline-none text-sm text-gray-900"
                        />
                        <p className="text-xs text-gray-500">Website price: {formatUGX(Number(formData.price || 0) + Number(formData.website_extra_fee || 0))}. Staff continue to see {formatUGX(formData.price)}.</p>
                      </div>
                    )}
                    <div className="flex justify-end gap-3">
                      <button type="button" onClick={resetForm} className="px-6 py-3 text-gray-500 font-bold text-sm hover:text-gray-700">
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="bg-yellow-500 px-8 py-3 rounded-xl text-black font-bold text-sm shadow-sm hover:bg-yellow-600 transition disabled:opacity-70 disabled:cursor-not-allowed flex items-center gap-2"
                      >
                        {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                        {isSubmitting ? 'Saving...' : (editingMenu ? 'Update' : 'Add Menu')}
                      </button>
                    </div>
                  </div>
              </form>
            </div>
          )}

          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17.5rem),1fr))] gap-5 pb-10 sm:gap-6">
            {menuItems.length === 0 ? (
              <p className="col-span-full rounded-2xl border border-dashed border-gray-300 bg-white px-6 py-12 text-center text-sm text-gray-500">
                {normalizedSearch ? 'No menu items match your search.' : 'No menu items yet.'}
              </p>
            ) : menuItems.map((item) => {
              const isNew = item.created_at && (new Date() - new Date(item.created_at)) / (1000 * 60 * 60) <= 48;
              const inventoryReviewMessage = getInventoryReviewMessage(item);
              return (
                <div
                  key={item.id}
                  className="group relative rounded-2xl overflow-hidden flex flex-col h-full transition-all duration-300 border shadow-sm hover:shadow-md hover:-translate-y-1 bg-white border-gray-200 hover:border-yellow-300"
                >
                  <div className="relative aspect-[4/3] shrink-0 overflow-hidden bg-gray-100">
                    {/* TOP LEFT: Station Tag */}
                    <div className="absolute top-3 left-3 z-10">
                      <span className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[8px] font-black uppercase tracking-widest border backdrop-blur-sm shadow-sm ${
                        item.station === 'Barista' ? 'bg-amber-100 text-amber-800 border-amber-200' :
                        item.station === 'Barman' ? 'bg-blue-100 text-blue-800 border-blue-200' :
                        'bg-emerald-100 text-emerald-800 border-emerald-200'
                      }`}>
                        {item.station === 'Barista' && <Coffee size={10} />}
                        {item.station === 'Barman' && <Wine size={10} />}
                        {(item.station === 'Kitchen' || !item.station) && <Utensils size={10} />}
                        {item.station || 'Kitchen'}
                      </span>
                    </div>

                    {/* TOP RIGHT: Live/Draft Status */}
                    <div className="absolute top-3 right-3 z-10 flex flex-col gap-2 items-end">
                      <span className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest border backdrop-blur-sm ${
                        item.published
                          ? "bg-emerald-100 text-emerald-700 border-emerald-200"
                          : "bg-gray-200 text-gray-600 border-gray-300"
                      }`}>
                        {item.published ? "Live" : "Draft"}
                      </span>
                      {isNew && (
                        <div className="bg-yellow-500 text-black text-[8px] font-black px-2 py-0.5 rounded-full shadow-sm flex items-center gap-1 uppercase tracking-widest border border-white/10">
                          <Sparkles size={8} fill="black" /> NEW
                        </div>
                      )}
                      {inventoryReviewMessage && (
                        <span
                          title={inventoryReviewMessage}
                          className="flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[8px] font-black uppercase tracking-widest text-amber-800"
                        >
                          <AlertCircle size={10} /> Review Inventory
                        </span>
                      )}
                    </div>

                    {item.image_url ? (
                      <img
                        src={getImageSrc(item.image_url)}
                        alt={item.name}
                        className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                        onError={(e) => { e.target.src = "https://via.placeholder.com/300?text=No+Image"; }}
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center h-full gap-2 text-gray-400">
                        <ImageIcon className="w-8 h-8 opacity-30" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-transparent opacity-30" />
                  </div>

                  <div className="p-4 md:p-5 flex-1 flex flex-col items-start text-left">
                    <div className="mb-2 flex min-h-[2.5rem] w-full items-start justify-between gap-2">
                      <h4 className="min-w-0 flex-1 break-words text-sm font-bold uppercase leading-tight tracking-tight text-gray-900 md:text-base">
                        {item.name}
                      </h4>
                      <div className="shrink-0 text-right">
                        {item.promotion_active && (
                          <span className="block whitespace-nowrap text-[10px] font-bold text-gray-400 line-through">
                            {formatUGX(item.list_price ?? item.price)}
                          </span>
                        )}
                        <span className="whitespace-nowrap text-sm font-black tracking-tight text-yellow-700 md:text-base">
                          {Number(item.price).toLocaleString()}
                        </span>
                        <div className="text-[7px] font-bold text-gray-500 uppercase -mt-1">UGX</div>
                        {item.promotion_active && (
                          <span className="mt-1 block text-[8px] font-black uppercase text-emerald-700">
                            Promo {item.promotion_discount_type === 'fixed'
                              ? `${formatUGX(item.promotion_discount_value)} off`
                              : `${item.promotion_discount_value}% off`}
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-[11px] md:text-xs line-clamp-2 mb-6 leading-snug font-normal h-8 overflow-hidden text-gray-500">
                      {item.description || `Signature dish prepared fresh at Kurax.`}
                    </p>

                    <div className="mt-auto w-full flex flex-wrap gap-2 pt-4 border-t border-gray-100">
                      <button
                        onClick={() => handleEdit(item)}
                        className="min-w-[6rem] flex-1 flex items-center justify-center gap-2 bg-gray-100 hover:bg-gray-200 py-2.5 rounded-xl transition text-[11px] font-black uppercase tracking-widest text-gray-700"
                      >
                        <Edit2 className="w-3.5 h-3.5 text-yellow-600" /> Edit
                      </button>
                      {item.efris_synced === true && String(item.efris_goods_type_code) === '101' && (
                        <button
                          type="button"
                          onClick={() => {
                            setStockInMenu(item);
                            setStockInForm({
                              quantity: '',
                              unitPrice: '',
                              stockInDate: currentKampalaDate(),
                              remarks: '',
                            });
                          }}
                          className="flex-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[10px] font-black uppercase tracking-widest text-emerald-800 transition hover:bg-emerald-100"
                        >
                          EFRIS Stock In
                        </button>
                      )}
                      <button
                        onClick={() => handleDelete(item.id)}
                        className="px-4 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl transition flex items-center justify-center border border-red-100"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </main>
      </div>
    </div>
  )
}