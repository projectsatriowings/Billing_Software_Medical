import React, { useState, useEffect, useRef } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Warehouse,
  Clock,
  Receipt,
  Lock,
  Crown,
  Package,
  Tag,
  Layers,
  BarChart2,
  Percent,
  Users,
  Truck,
  Briefcase,
  Bell,
  UserCog,
  Settings,
  LogOut,
  MoreHorizontal,
  X,
  ChevronRight,
  TrendingUp,
  FileText,
  DollarSign,
  ArrowRightLeft,
  Sliders,
  CreditCard,
  ShoppingBag,
  BookOpen,
} from 'lucide-react';
import type { User, Shop, Party } from '../../api';
import { Tooltip } from '../common/Tooltip';

export interface ResponsiveNavbarProps {
  user: User;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  shop: Shop | null;
  isModuleVisible: (key: string) => boolean;
  isPlanFeatureUnlocked?: (featureKey?: string) => boolean;
  onLockedFeatureClick?: (label: string) => void;
  activeShiftNumber?: string | null;
  unreadShiftNotifCount?: number;
  itemsCount?: number;
  parties?: Party[];
  onLogout: () => void;
  onOpenSettings: () => void;
  onInventoryClick: () => void;
  onPurchasesClick: () => void;
}

interface MobileNavItem {
  id: string;
  label: string;
  fullLabel: string;
  icon: React.ReactNode;
  badge?: string | number | null;
  badgeActive?: boolean;
}

interface TabletNavItem {
  id: string;
  label: string;
  fullLabel: string;
  icon: ((active: boolean) => React.ReactNode) | React.ReactNode;
  visible?: boolean;
  badge?: string | number | null;
  badgeActive?: boolean;
}

export const ResponsiveNavbar: React.FC<ResponsiveNavbarProps> = ({
  user,
  activeTab,
  setActiveTab,
  shop,
  isModuleVisible,
  isPlanFeatureUnlocked = () => true,
  onLockedFeatureClick,
  activeShiftNumber = null,
  unreadShiftNotifCount = 0,
  itemsCount = 0,
  parties = [],
  onLogout,
  onOpenSettings,
  onInventoryClick,
  onPurchasesClick,
}) => {
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const isCashier = user?.role === 'cashier';
  const isSuperAdmin = Boolean(
    user && (user.role === 'owner' || user.role === 'admin' || String(user.role).toUpperCase() === 'SUPER_ADMIN' || String(user.role).toLowerCase() === 'superadmin' || String(user.role).toLowerCase() === 'admin' || String(user.role).toLowerCase() === 'owner')
  );
  const isManager = Boolean(
    user && (user.role === 'manager' || user.role === 'store_manager' || String(user.role).toLowerCase() === 'storemanager' || String(user.role).toLowerCase() === 'manager' || String(user.role).toLowerCase() === 'store_manager')
  );
  const hideBottomNav = isSuperAdmin || isManager;

  // Close more menu on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    if (showMoreMenu) {
      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [showMoreMenu]);

  const TAB_FEATURE_KEY: Record<string, string> = {
    dashboard: 'dashboard',
    pos: 'pos_billing',
    wholesale: 'wholesale_billing',
    'wholesale-invoices': 'wholesale_billing',
    'wholesale-analysis': 'wholesale_billing',
    items: 'items_categories',
    categories: 'items_categories',
    inventory: 'inventory_hub',
    'stock-transfer': 'multi_branch',
    'product-movement': 'stock_movement_insights',
    'sales-analysis': 'advanced_analytics',
    promotions: 'promotions',
    customers: 'customers',
    suppliers: 'supplier_management',
    invoices: 'accounts_finance',
    purchases: 'purchase_management',
    payments: 'accounts_finance',
    'day-closing': 'accounts_finance',
    'gst-overview': 'gst_filing',
    'gst-gstr1': 'gst_filing',
    'gst-itc-reconciliation': 'gst_filing',
    'gst-gstr3b': 'gst_filing',
    'user-management': 'user_branch_management',
  };

  const TAB_LABEL_MAP: Record<string, string> = {
    dashboard: 'Dashboard',
    pos: 'POS Counter',
    wholesale: 'Wholesale Billing',
    'wholesale-invoices': 'Invoices & Khata Ledger',
    'wholesale-analysis': 'Wholesale Sales Analysis',
    items: 'Products',
    categories: 'Categories',
    inventory: 'Inventory Hub',
    'stock-transfer': 'Stock Transfer',
    'product-movement': 'Stock Report',
    'sales-analysis': 'Sales Analysis',
    promotions: 'Discounts & Offers',
    customers: 'Customers',
    suppliers: 'Suppliers',
    invoices: 'Sales & Invoices',
    purchases: 'Purchases',
    payments: 'Payments',
    'day-closing': 'Day Closing',
    'gst-overview': 'GST Overview',
    'gst-gstr1': 'GSTR-1',
    'gst-itc-reconciliation': 'ITC Reconciliation',
    'gst-gstr3b': 'GSTR-3B',
    'user-management': 'User Management',
  };

  const isTabLocked = (tab: string) => {
    const fKey = TAB_FEATURE_KEY[tab];
    return Boolean(fKey && !isPlanFeatureUnlocked(fKey));
  };

  const handleSelectTab = (tab: string) => {
    setShowMoreMenu(false);
    if (isTabLocked(tab)) {
      onLockedFeatureClick?.(TAB_LABEL_MAP[tab] || tab);
      return;
    }
    if (tab === 'purchases') {
      onPurchasesClick();
    } else if (tab === 'inventory') {
      onInventoryClick();
    } else if (tab === 'settings') {
      onOpenSettings();
    } else {
      setActiveTab(tab);
    }
  };

  const renderSheetBtn = (
    tabId: string,
    label: string,
    icon: React.ReactNode,
    badge?: number | null,
    badgeAlert?: boolean,
  ) => {
    const locked = isTabLocked(tabId);
    const active = !locked && activeTab === tabId;
    return (
      <button
        type="button"
        className={`sheet-item-card ${active ? 'active' : ''}`}
        style={locked ? { opacity: 0.58 } : undefined}
        onClick={() => handleSelectTab(tabId)}
      >
        {icon}
        <span>{label}</span>
        {locked ? (
          <Crown size={14} style={{ color: '#d97706', marginLeft: 'auto', flexShrink: 0 }} />
        ) : badge && badge > 0 ? (
          <span className={`sheet-item-badge ${badgeAlert ? 'alert' : ''}`}>{badge}</span>
        ) : null}
      </button>
    );
  };

  // Determine Primary Mobile Navigation Items (Max 4 items + More button)
  const mobilePrimaryItems: MobileNavItem[] = (() => {
    if (isCashier) {
      return [
        {
          id: 'pos',
          label: 'POS',
          fullLabel: 'POS Counter',
          icon: <ShoppingCart size={21} strokeWidth={2.2} />,
          badge: null,
        },
        {
          id: 'shifts',
          label: 'Shifts',
          fullLabel: 'My Cashier Shift',
          icon: <Clock size={21} strokeWidth={2.2} />,
          badge: activeShiftNumber ? 'Active' : null,
          badgeActive: Boolean(activeShiftNumber),
        },
        {
          id: 'invoices',
          label: 'Bills',
          fullLabel: 'Recent Bills',
          icon: <Receipt size={21} strokeWidth={2.2} />,
          badge: null,
        },
        {
          id: 'day-closing',
          label: 'Closing',
          fullLabel: 'Day Closing',
          icon: <Lock size={21} strokeWidth={2.2} />,
          badge: null,
        },
      ];
    }

    if (isSuperAdmin) {
      return [
        {
          id: 'dashboard',
          label: 'Dashboard',
          fullLabel: 'HQ Dashboard',
          icon: <LayoutDashboard size={21} strokeWidth={2.2} />,
          badge: null,
        },
        {
          id: 'pos',
          label: 'POS',
          fullLabel: 'POS Counter',
          icon: <ShoppingCart size={21} strokeWidth={2.2} />,
          badge: null,
        },
        {
          id: 'items',
          label: 'Products',
          fullLabel: 'Product Catalog',
          icon: <Package size={21} strokeWidth={2.2} />,
          badge: itemsCount > 0 ? itemsCount : null,
        },
      ];
    }

    // Store Manager
    return [
      {
        id: 'dashboard',
        label: 'Dashboard',
        fullLabel: 'Store Dashboard',
        icon: <LayoutDashboard size={21} strokeWidth={2.2} />,
        badge: null,
      },
      {
        id: 'pos',
        label: 'POS',
        fullLabel: 'POS Counter',
        icon: <ShoppingCart size={21} strokeWidth={2.2} />,
        badge: null,
      },
      {
        id: 'items',
        label: 'Products',
        fullLabel: 'Product Catalog',
        icon: <Package size={21} strokeWidth={2.2} />,
        badge: itemsCount > 0 ? itemsCount : null,
      },
      {
        id: 'sales-analysis',
        label: 'Sales',
        fullLabel: 'Sales Analysis',
        icon: <BarChart2 size={21} strokeWidth={2.2} />,
        badge: null,
      },
    ];
  })();

  // Determine Tablet Primary Navigation Items (Vertical Icon Sidebar)
  const tabletPrimaryItems: TabletNavItem[] = (() => {
    if (isCashier) {
      return [
        { id: 'pos', label: 'POS', fullLabel: 'POS Counter', icon: (active: boolean) => <ShoppingCart size={22} strokeWidth={active ? 2.6 : 2.0} /> },
        {
          id: 'shifts',
          label: 'Shifts',
          fullLabel: 'My Cashier Shift',
          icon: (active: boolean) => <Clock size={22} strokeWidth={active ? 2.6 : 2.0} />,
          badge: activeShiftNumber ? 'Active' : null,
          badgeActive: Boolean(activeShiftNumber),
        },
        { id: 'invoices', label: 'Bills', fullLabel: 'Recent Bills', icon: (active: boolean) => <Receipt size={22} strokeWidth={active ? 2.6 : 2.0} /> },
        { id: 'day-closing', label: 'Closing', fullLabel: 'Day Closing', icon: (active: boolean) => <Lock size={22} strokeWidth={active ? 2.6 : 2.0} /> },
      ];
    }

    const items: TabletNavItem[] = [
      { id: 'dashboard', label: 'Dashboard', fullLabel: isSuperAdmin ? 'HQ Dashboard' : 'Store Dashboard', icon: (active: boolean) => <LayoutDashboard size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('dashboard') },
      { id: 'pos', label: 'POS', fullLabel: 'POS Counter', icon: (active: boolean) => <ShoppingCart size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('pos') },
      { id: 'items', label: 'Products', fullLabel: 'Product Catalog', icon: (active: boolean) => <Package size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('items'), badge: itemsCount > 0 ? itemsCount : null },
      { id: 'sales-analysis', label: 'Sales', fullLabel: 'Sales Analytics', icon: (active: boolean) => <BarChart2 size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('sales-analysis') },
      { id: 'customers', label: 'Customers', fullLabel: 'Customer Directory', icon: (active: boolean) => <Users size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('customers') },
      { id: 'inventory', label: 'Inventory', fullLabel: 'Inventory Hub', icon: (active: boolean) => <Layers size={22} strokeWidth={active ? 2.6 : 2.0} />, visible: isModuleVisible('inventory') },
    ];

    return items.filter((item) => item.visible !== false);
  })();

  // Secondary Modules List for "More" Sheet/Menu (Categorized)
  const customersCount = parties.filter((p) => (p.type === 'customer' || !p.type) && p.customerType !== 'wholesale').length;
  const suppliersCount = parties.filter((p) => p.type === 'supplier').length;

  return (
    <>
      {/* =========================================================================
          1. TABLET DEDICATED VERTICAL ICON-ONLY SIDEBAR (768px - 1199px)
         ========================================================================= */}
      <aside className="responsive-tablet-sidebar" aria-label="Tablet Vertical Navigation">
        <div className="tab-sidebar-top">
          <Tooltip label={shop?.name || 'Home'} position="right">
            <button
              type="button"
              className="tab-sidebar-brand-btn"
              onClick={() => handleSelectTab(isCashier ? 'pos' : 'dashboard')}
              aria-label={shop?.name || 'Home'}
            >
              {shop?.logoUrl ? (
                <img src={shop.logoUrl} alt="Logo" className="tab-brand-img" />
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <path d="M12 2L2 22h20L12 2z" />
                </svg>
              )}
            </button>
          </Tooltip>
        </div>

        <div className="tab-sidebar-items">
          {tabletPrimaryItems.map((item) => {
            const locked = isTabLocked(item.id);
            const isActive = !locked && activeTab === item.id;
            const itemLabel = locked ? `${item.fullLabel || item.label} (Upgrade Plan)` : (item.fullLabel || item.label);
            return (
              <Tooltip key={item.id} label={itemLabel} position="right">
                <button
                  type="button"
                  className={`tab-icon-item ${isActive ? 'active' : ''}`}
                  style={locked ? { opacity: 0.52 } : undefined}
                  onClick={() => handleSelectTab(item.id)}
                  aria-label={itemLabel}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <div className="tab-icon-wrap">
                    {typeof item.icon === 'function' ? item.icon(isActive) : item.icon}
                    {locked ? (
                      <Crown size={11} style={{ color: '#d97706', position: 'absolute', top: -2, right: -4 }} />
                    ) : item.badge ? (
                      item.badgeActive ? (
                        <span
                          className="tab-icon-badge active-pulse"
                          title="Active"
                          aria-label="Active"
                          role="status"
                        />
                      ) : (
                        <span className="tab-icon-badge">{item.badge}</span>
                      )
                    ) : null}
                  </div>
                </button>
              </Tooltip>
            );
          })}

          <Tooltip label="More Modules" position="right">
            <button
              type="button"
              className={`tab-icon-item tab-more-icon-item ${showMoreMenu ? 'active' : ''}`}
              onClick={() => setShowMoreMenu((prev) => !prev)}
              aria-label="More Modules"
              aria-expanded={showMoreMenu}
            >
              <div className="tab-icon-wrap">
                <MoreHorizontal size={22} strokeWidth={showMoreMenu ? 2.6 : 2.0} />
              </div>
            </button>
          </Tooltip>
        </div>

        <div className="tab-sidebar-bottom">
          {!isCashier && isModuleVisible('notifications') && (
            <Tooltip label={`Notifications (${unreadShiftNotifCount} unread)`} position="right">
              <button
                type="button"
                className={`tab-icon-item ${activeTab === 'notifications' ? 'active' : ''}`}
                onClick={() => handleSelectTab('notifications')}
                aria-label="Notifications"
              >
                <div className="tab-icon-wrap">
                  <Bell size={20} strokeWidth={activeTab === 'notifications' ? 2.6 : 2.0} />
                  {unreadShiftNotifCount > 0 && <span className="tab-notif-dot" />}
                </div>
              </button>
            </Tooltip>
          )}

          {!isCashier && isModuleVisible('settings') && (
            <Tooltip label="Store Settings" position="right">
              <button
                type="button"
                className={`tab-icon-item ${activeTab === 'settings' ? 'active' : ''}`}
                onClick={onOpenSettings}
                aria-label="Settings"
              >
                <div className="tab-icon-wrap">
                  <Settings size={20} strokeWidth={activeTab === 'settings' ? 2.6 : 2.0} />
                </div>
              </button>
            </Tooltip>
          )}

          <Tooltip label="Logout" position="right">
            <button
              type="button"
              className="tab-icon-item tab-logout-icon-item"
              onClick={onLogout}
              aria-label="Logout"
            >
              <div className="tab-icon-wrap">
                <LogOut size={20} strokeWidth={2.0} />
              </div>
            </button>
          </Tooltip>
        </div>
      </aside>

      {/* =========================================================================
          2. MOBILE FIXED BOTTOM NAVIGATION BAR (<= 767px) - ICONS ONLY
         ========================================================================= */}
      {!hideBottomNav && (
        <nav className="responsive-mobile-bottom-nav" aria-label="Mobile Navigation">
          {mobilePrimaryItems.map((item) => {
            const isActive = activeTab === item.id;
            const itemLabel = item.fullLabel || item.label;
            return (
              <Tooltip key={item.id} label={itemLabel} position="top">
                <button
                  type="button"
                  className={`mobile-icon-btn ${isActive ? 'active' : ''}`}
                  onClick={() => handleSelectTab(item.id)}
                  aria-label={itemLabel}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <div className="mobile-icon-wrap">
                    {item.icon}
                    {item.badge && (
                      item.badgeActive ? (
                        <span
                          className="mobile-icon-badge active-pulse"
                          title="Active"
                          aria-label="Active"
                          role="status"
                        />
                      ) : (
                        <span className="mobile-icon-badge">
                          {item.badge}
                        </span>
                      )
                    )}
                  </div>
                </button>
              </Tooltip>
            );
          })}

          <Tooltip label="More Modules and Options" position="top">
            <button
              type="button"
              className={`mobile-icon-btn mobile-more-btn ${showMoreMenu ? 'active' : ''}`}
              onClick={() => setShowMoreMenu((prev) => !prev)}
              aria-label="More"
              aria-expanded={showMoreMenu}
            >
              <div className="mobile-icon-wrap">
                <MoreHorizontal size={22} strokeWidth={showMoreMenu ? 2.6 : 2.0} />
              </div>
            </button>
          </Tooltip>
        </nav>
      )}

      {/* =========================================================================
          3. ACCESSIBLE "MORE" NAVIGATION MENU / SHEET (MOBILE & TABLET)
         ========================================================================= */}
      {showMoreMenu && (
        <div
          className="responsive-more-overlay"
          onClick={() => setShowMoreMenu(false)}
          aria-modal="true"
          role="dialog"
        >
          <div
            ref={moreMenuRef}
            className="responsive-more-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sheet Handle */}
            <div className="sheet-drag-handle" />

            {/* Sheet Header */}
            <div className="sheet-header">
              <div className="sheet-header-title-box">
                <span className="sheet-store-title">{shop?.name || 'Adaptive POS'}</span>
                <span className="sheet-role-badge">
                  {isSuperAdmin ? 'Super Admin' : isManager ? 'Store Manager' : 'Cashier'}
                </span>
              </div>
              <button
                type="button"
                className="sheet-close-btn"
                onClick={() => setShowMoreMenu(false)}
                aria-label="Close menu"
              >
                <X size={20} />
              </button>
            </div>

            {/* Sheet Scrollable Navigation Grid */}
            <div className="sheet-content-scroll">
              {/* Category: Catalog & Inventory */}
              {!isCashier && (isModuleVisible('items') || isModuleVisible('categories') || isModuleVisible('inventory')) && (
                <div className="sheet-section">
                  <div className="sheet-section-title">Catalog &amp; Inventory</div>
                  <div className="sheet-items-grid">
                    {isModuleVisible('items') && renderSheetBtn('items', 'Products', <Package size={18} />, itemsCount)}
                    {isModuleVisible('categories') && renderSheetBtn('categories', 'Categories', <Tag size={18} />)}
                    {isModuleVisible('inventory.adjustment') && renderSheetBtn('inventory', 'Adjustment', <Sliders size={18} />)}
                    {isModuleVisible('inventory.transfers') && renderSheetBtn('stock-transfer', 'Stock Transfer', <ArrowRightLeft size={18} />)}
                    {isModuleVisible('inventory.reports') && renderSheetBtn('product-movement', 'Stock Report', <FileText size={18} />)}
                  </div>
                </div>
              )}

              {/* Category: Sales & CRM */}
              {!isCashier && (isModuleVisible('customers') || isModuleVisible('suppliers') || isModuleVisible('promotions') || isModuleVisible('sales-analysis')) && (
                <div className="sheet-section">
                  <div className="sheet-section-title">Sales &amp; Relationships</div>
                  <div className="sheet-items-grid">
                    {isModuleVisible('sales-analysis') && renderSheetBtn('sales-analysis', 'Sales Analytics', <BarChart2 size={18} />)}
                    {isModuleVisible('promotions') && renderSheetBtn('promotions', 'Offers & Deals', <Percent size={18} />)}
                    {renderSheetBtn('wholesale', 'Wholesale Billing', <Warehouse size={18} />)}
                    {renderSheetBtn('wholesale-invoices', 'Invoices & Khata Ledger', <BookOpen size={18} />)}
                    {renderSheetBtn('wholesale-analysis', 'Wholesale Sales Analysis', <TrendingUp size={18} />)}
                    {isModuleVisible('customers') && renderSheetBtn('customers', 'Customers', <Users size={18} />, customersCount)}
                    {isModuleVisible('suppliers') && renderSheetBtn('suppliers', 'Suppliers', <Truck size={18} />, suppliersCount)}
                  </div>
                </div>
              )}

              {/* Category: Accounts & Invoicing */}
              {(!isCashier && isModuleVisible('accounts')) || isCashier ? (
                <div className="sheet-section">
                  <div className="sheet-section-title">Finance &amp; Invoices</div>
                  <div className="sheet-items-grid">
                    {renderSheetBtn('invoices', isCashier ? 'Recent Bills' : 'Sales & Invoices', <Receipt size={18} />)}
                    {!isCashier && isModuleVisible('accounts.purchases') && renderSheetBtn('purchases', 'Purchases', <ShoppingBag size={18} />)}
                    {!isCashier && isModuleVisible('accounts.payments') && renderSheetBtn('payments', 'Payments', <CreditCard size={18} />)}
                    {renderSheetBtn('day-closing', 'Day Closing', <Lock size={18} />)}
                  </div>
                </div>
              ) : null}

              {/* Category: GST Filing */}
              {!isCashier && isModuleVisible('gst') && (
                <div className="sheet-section">
                  <div className="sheet-section-title">GST Compliance</div>
                  <div className="sheet-items-grid">
                    {isModuleVisible('gst.overview') && renderSheetBtn('gst-overview', 'GST Overview', <FileText size={18} />)}
                    {isModuleVisible('gst.gstr1') && renderSheetBtn('gst-gstr1', 'GSTR-1', <FileText size={18} />)}
                    {isModuleVisible('gst.itc') && renderSheetBtn('gst-itc-reconciliation', 'ITC Register & 2B', <FileText size={18} />)}
                    {isModuleVisible('gst.gstr3b') && renderSheetBtn('gst-gstr3b', 'GSTR-3B Prep', <FileText size={18} />)}
                  </div>
                </div>
              )}

              {/* Category: Administration & Settings */}
              <div className="sheet-section">
                <div className="sheet-section-title">Administration</div>
                <div className="sheet-items-grid">
                  {!isCashier && isModuleVisible('notifications') &&
                    renderSheetBtn('notifications', 'Notifications', <Bell size={18} />, unreadShiftNotifCount, true)}
                  {!isCashier && (isSuperAdmin || isManager) && isModuleVisible('user-management') &&
                    renderSheetBtn('user-management', 'User Management', <UserCog size={18} />)}
                  {!isCashier && isModuleVisible('settings') &&
                    renderSheetBtn('settings', 'Store Settings', <Settings size={18} />)}
                </div>
              </div>
            </div>

            {/* Sheet Footer: User Profile & Logout */}
            <div className="sheet-footer">
              <div className="sheet-user-info">
                <div className="sheet-avatar">
                  {(user?.name || 'User').slice(0, 1).toUpperCase()}
                </div>
                <div className="sheet-user-meta">
                  <span className="sheet-user-name">{(user?.name || 'User').trim()}</span>
                  <span className="sheet-user-email">
                    {user?.email || (isCashier ? 'Cashier Terminal' : 'Staff')}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="sheet-logout-btn"
                onClick={() => {
                  setShowMoreMenu(false);
                  onLogout();
                }}
              >
                <LogOut size={16} />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
