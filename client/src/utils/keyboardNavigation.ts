/**
 * Universal Keyboard Navigation Utility for Antigravity Billing / Retail ERP
 *
 * Provides smooth, fast data-entry keyboard navigation across all roles (Super Admin, Store Manager, Cashier):
 * 1. Table / Grid Row Navigation:
 *    - Pressing Enter moves to the next editable column field in the current row (e.g. Product Name -> Size -> SKU -> Barcode -> Category -> UOM -> Cost Price -> Selling Price -> Offer % -> Incoming Stock -> Reorder Level).
 *    - On the last editable column of a row, Enter moves to the first editable column of the next row.
 *    - On the last editable column of the last row, Enter focuses the primary action button (e.g. "+ Add Row", "Review & Import", "Save").
 *    - Shift + Enter moves backward to the previous editable column or row.
 * 2. Form & Modal Navigation:
 *    - Pressing Enter moves forward to the next input/select in the container.
 *    - On the last field, Enter focuses the primary submit/action button.
 *    - Shift + Enter moves backward to the previous field.
 * 3. Sidebar Keyboard Navigation:
 *    - Alt+S or Ctrl+[ focuses the sidebar from anywhere.
 *    - Inside sidebar: Arrow Down / Up navigates menu items, Home/End jumps to top/bottom, Enter activates.
 *    - Escape returns focus to the main application view.
 * 4. Fast POS Shortcuts:
 *    - F1 switches to POS Counter from anywhere.
 * 5. Safe Isolation & Preservation:
 *    - Textarea multiline editing is fully preserved (Enter creates newlines).
 *    - Button / Link native activation on Enter is fully preserved.
 *    - Any element with existing onKeyDown that calls e.preventDefault() is respected.
 */

function isElementVisible(el: HTMLElement): boolean {
  if (!el) return false;
  // If element is hidden via display:none or visibility:hidden or detached
  if (el.offsetWidth === 0 && el.offsetHeight === 0 && el.getClientRects().length === 0) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  return true;
}

function isNavigableField(el: Element): el is HTMLInputElement | HTMLSelectElement {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) {
    return false;
  }

  // Disabled or readonly fields are not navigable
  if (el.disabled || (el as HTMLInputElement).readOnly) {
    return false;
  }

  // Check tabIndex
  if (el.tabIndex < 0) {
    return false;
  }

  // Opt-out attribute
  if (el.getAttribute('data-no-enter-nav') === 'true') {
    return false;
  }

  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    // Exclude non-text/selection inputs that shouldn't auto-advance on Enter
    if (['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file'].includes(type)) {
      return false;
    }
  }

  return isElementVisible(el);
}

/**
 * Returns all visible, enabled, editable inputs & selects inside a given container
 */
export function getNavigableFields(container: HTMLElement): Array<HTMLInputElement | HTMLSelectElement> {
  const elements = container.querySelectorAll<HTMLElement>('input, select');
  const result: Array<HTMLInputElement | HTMLSelectElement> = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (isNavigableField(el)) {
      result.push(el);
    }
  }
  return result;
}

/**
 * Safely focuses an element and selects its text content for quick overwriting / editing
 */
export function focusAndSelect(el: HTMLElement | null) {
  if (!el) return;
  try {
    el.focus({ preventScroll: false });
    // Scroll element smoothly into view if in a scrollable table or modal
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (el instanceof HTMLInputElement) {
      const type = (el.type || '').toLowerCase();
      // Only select on text-like inputs
      if (['text', 'search', 'tel', 'url', 'email', 'number', 'password'].includes(type) || !type) {
        el.select();
      }
    }
  } catch {
    // Ignore any selection errors on certain HTML5 inputs
  }
}

/**
 * Finds the primary action button to focus when reaching the end of a table or form
 */
function findPrimaryActionButton(container: HTMLElement): HTMLElement | null {
  // First priority: Add Row button if user is in an editable grid/table
  const addRowBtn = container.querySelector<HTMLButtonElement>(
    '#bulk-add-row-btn, button[data-add-row="true"]'
  );
  if (addRowBtn && isElementVisible(addRowBtn) && !addRowBtn.disabled) {
    return addRowBtn;
  }

  const allButtons = container.querySelectorAll<HTMLButtonElement>('button');
  for (let i = 0; i < allButtons.length; i++) {
    const btn = allButtons[i];
    if (!isElementVisible(btn) || btn.disabled) continue;
    const text = (btn.textContent || '').trim().toLowerCase();
    if (text === 'add row' || text === '+ add row' || text.startsWith('+ add')) {
      return btn;
    }
  }

  // Second priority: Submit / Review / Save button
  const submitSelectors = [
    'button[data-enter-target="true"]',
    '#bulk-review-import-btn',
    'button[type="submit"]',
    'button.btn-primary',
    'button.primary-btn',
    'button.rl-submit-btn',
    'button.modern-btn-submit',
  ];

  for (const selector of submitSelectors) {
    const btn = container.querySelector<HTMLElement>(selector);
    if (btn && isElementVisible(btn) && !(btn as HTMLButtonElement).disabled) {
      return btn;
    }
  }

  // Third priority: any button with text like Save / Review / Submit / Import
  for (let i = 0; i < allButtons.length; i++) {
    const btn = allButtons[i];
    if (!isElementVisible(btn) || btn.disabled) continue;
    const text = (btn.textContent || '').trim().toLowerCase();
    if (
      text.includes('review & import') ||
      text.includes('import') ||
      text.includes('save') ||
      text.includes('submit') ||
      text.includes('confirm') ||
      text.includes('login') ||
      text.includes('sign in')
    ) {
      return btn;
    }
  }

  return null;
}

/**
 * Global keydown listener for Enter / Shift+Enter navigation, Sidebar navigation, and F1 POS shortcut
 */
export function handleGlobalKeyboardNavigation(e: KeyboardEvent) {
  // ── 0. GLOBAL SHORTCUT: F1 -> Switch to POS Counter ──────────────────────────
  if (e.key === 'F1') {
    const posNavBtn = document.querySelector<HTMLButtonElement>('.sidebar-nav-item[title*="POS Counter"]');
    if (posNavBtn) {
      e.preventDefault();
      posNavBtn.click();
      return;
    }
  }

  // ── 1. GLOBAL SHORTCUT: Alt+S -> Jump to Sidebar ─────────────────────────────
  if ((e.altKey && (e.key === 's' || e.key === 'S')) || (e.ctrlKey && e.key === '[')) {
    const sidebar = document.querySelector<HTMLElement>('.app-sidebar');
    if (sidebar) {
      e.preventDefault();
      const activeItem = sidebar.querySelector<HTMLButtonElement>('.sidebar-nav-item.active') ||
        sidebar.querySelector<HTMLButtonElement>('.sidebar-nav-item');
      if (activeItem) {
        activeItem.focus();
        activeItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      return;
    }
  }

  // ── 2. SIDEBAR KEYBOARD NAVIGATION (Arrows, Home, End, Escape) ───────────────
  const activeSidebar = document.activeElement?.closest<HTMLElement>('.app-sidebar');
  if (activeSidebar) {
    const sidebarButtons = Array.from(
      activeSidebar.querySelectorAll<HTMLButtonElement>('.sidebar-nav-item, .sidebar-action-row-btn')
    ).filter((btn) => isElementVisible(btn) && !btn.disabled);

    const currentActiveBtn = document.activeElement as HTMLButtonElement | null;
    const currentIndex = currentActiveBtn ? sidebarButtons.indexOf(currentActiveBtn) : -1;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIndex = currentIndex < sidebarButtons.length - 1 ? currentIndex + 1 : 0;
      sidebarButtons[nextIndex]?.focus();
      sidebarButtons[nextIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevIndex = currentIndex > 0 ? currentIndex - 1 : sidebarButtons.length - 1;
      sidebarButtons[prevIndex]?.focus();
      sidebarButtons[prevIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      sidebarButtons[0]?.focus();
      sidebarButtons[0]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      sidebarButtons[sidebarButtons.length - 1]?.focus();
      sidebarButtons[sidebarButtons.length - 1]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      const mainContent = document.querySelector<HTMLElement>('main, .tab-content-wrapper, .pos-container');
      mainContent?.focus();
      return;
    }
  }

  // ── 3. FORM & TABLE NAVIGATION (Enter / Shift+Enter) ─────────────────────────
  // Only handle Enter key without modifier keys (except Shift for reverse navigation)
  if (e.key !== 'Enter' || e.ctrlKey || e.altKey || e.metaKey) {
    return;
  }

  // If a specialized handler already called e.preventDefault(), honor it (e.g. POS catalog search, custom barcode scanner)
  if (e.defaultPrevented) {
    return;
  }

  const active = document.activeElement as HTMLElement | null;
  if (!active) return;

  // Preserve native behavior for textareas (multiline typing) and buttons/links
  const tagName = active.tagName.toLowerCase();
  if (tagName === 'textarea' || tagName === 'button' || tagName === 'a') {
    return;
  }

  // Preserve native behavior for checkboxes and radio buttons (Enter/Space toggles them)
  if (active instanceof HTMLInputElement) {
    const inputType = (active.type || '').toLowerCase();
    if (['checkbox', 'radio', 'submit', 'button', 'reset', 'file'].includes(inputType)) {
      return;
    }
  }

  // Must be a navigable input or select
  if (!isNavigableField(active)) {
    return;
  }

  const isReverse = e.shiftKey;

  // ───────────────────────────────────────────────────────────────────────────
  // SCENARIO 1: ELEMENT IS INSIDE A TABLE ROW (<tr>)
  // ───────────────────────────────────────────────────────────────────────────
  const currentRow = active.closest('tr');
  if (currentRow) {
    const rowFields = getNavigableFields(currentRow);
    const currentIndex = rowFields.indexOf(active);

    if (currentIndex !== -1) {
      if (!isReverse) {
        // Move to NEXT column in the current row
        if (currentIndex < rowFields.length - 1) {
          e.preventDefault();
          focusAndSelect(rowFields[currentIndex + 1]);
          return;
        }

        // On the LAST column of the row -> Move to FIRST column of NEXT row
        const table = currentRow.closest('table, tbody') || currentRow.parentElement;
        if (table) {
          const allRows = Array.from(table.querySelectorAll('tr'));
          const currentRowIdx = allRows.indexOf(currentRow);

          let nextRowFirstField: HTMLElement | null = null;
          for (let i = currentRowIdx + 1; i < allRows.length; i++) {
            const nextFields = getNavigableFields(allRows[i]);
            if (nextFields.length > 0) {
              nextRowFirstField = nextFields[0];
              break;
            }
          }

          if (nextRowFirstField) {
            e.preventDefault();
            focusAndSelect(nextRowFirstField);
            return;
          }

          // Last row in table reached: Focus primary action button (+ Add Row, Review & Import, Save)
          const modalOrContainer =
            currentRow.closest('[role="dialog"]') ||
            currentRow.closest('.modal-content') ||
            currentRow.closest('.modal') ||
            table.parentElement ||
            document.body;

          const actionBtn = findPrimaryActionButton(modalOrContainer as HTMLElement);
          if (actionBtn) {
            e.preventDefault();
            actionBtn.focus();
            return;
          }
        }
      } else {
        // Shift + Enter: Move to PREVIOUS column in the current row
        if (currentIndex > 0) {
          e.preventDefault();
          focusAndSelect(rowFields[currentIndex - 1]);
          return;
        }

        // On the FIRST column of the row -> Move to LAST column of PREVIOUS row
        const table = currentRow.closest('table, tbody') || currentRow.parentElement;
        if (table) {
          const allRows = Array.from(table.querySelectorAll('tr'));
          const currentRowIdx = allRows.indexOf(currentRow);

          let prevRowLastField: HTMLElement | null = null;
          for (let i = currentRowIdx - 1; i >= 0; i--) {
            const prevFields = getNavigableFields(allRows[i]);
            if (prevFields.length > 0) {
              prevRowLastField = prevFields[prevFields.length - 1];
              break;
            }
          }

          if (prevRowLastField) {
            e.preventDefault();
            focusAndSelect(prevRowLastField);
            return;
          }

          // If no previous row in the table, check if there are fields before the table in the container
          const modalOrContainer =
            currentRow.closest('[role="dialog"]') ||
            currentRow.closest('.modal-content') ||
            currentRow.closest('.modal') ||
            table.parentElement ||
            document.body;

          const containerFields = getNavigableFields(modalOrContainer as HTMLElement);
          const activeIdxInContainer = containerFields.indexOf(active);
          if (activeIdxInContainer > 0) {
            e.preventDefault();
            focusAndSelect(containerFields[activeIdxInContainer - 1]);
            return;
          }
        }
      }
    }
    return;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // SCENARIO 2: GENERAL FORM / MODAL / CARD / CONTAINER
  // ───────────────────────────────────────────────────────────────────────────
  const container =
    active.closest('form') ||
    active.closest('[role="dialog"]') ||
    active.closest('.modal-content') ||
    active.closest('.modal') ||
    active.closest('.bento-modal') ||
    active.closest('.card') ||
    active.closest('.auth-card') ||
    active.closest('main') ||
    document.body;

  const allFields = getNavigableFields(container as HTMLElement);
  const currentIndex = allFields.indexOf(active);

  if (currentIndex !== -1) {
    if (!isReverse) {
      if (currentIndex < allFields.length - 1) {
        e.preventDefault();
        focusAndSelect(allFields[currentIndex + 1]);
        return;
      }

      // Reached the last field of the form/modal -> focus submit/action button
      const actionBtn = findPrimaryActionButton(container as HTMLElement);
      if (actionBtn) {
        e.preventDefault();
        actionBtn.focus();
        return;
      }
    } else {
      if (currentIndex > 0) {
        e.preventDefault();
        focusAndSelect(allFields[currentIndex - 1]);
        return;
      }
    }
  }
}

/**
 * Initializes keyboard navigation globally on window.
 * Returns a cleanup function.
 */
export function initGlobalKeyboardNavigation(): () => void {
  // Use bubble phase so element-specific keydown handlers run first
  window.addEventListener('keydown', handleGlobalKeyboardNavigation, false);
  return () => {
    window.removeEventListener('keydown', handleGlobalKeyboardNavigation, false);
  };
}
