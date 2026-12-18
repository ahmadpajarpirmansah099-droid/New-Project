(function (root) {
  'use strict';

  let currentTab = 'active';
  let searchQuery = '';

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char];
    });
  }
  function number(value) {
    return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(value) || 0);
  }
  function percent(value) {
    return value == null ? '—' : number(value) + '%';
  }
  function money(value) {
    return 'Rp ' + new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(value) || 0);
  }
  function notify(message) {
    if (typeof root.toast === 'function') root.toast(message);
  }
  function getRoot() { return root.document.getElementById('menuDataRoot'); }
  function materials() { return root.MasterDataService.listItems({ status: 'active' }); }
  function wips() { return root.WipService.listWips({ status: 'active' }); }

  function componentOptions(type, selectedId) {
    const entries = type === 'wip' ? wips() : materials();
    return '<option value="">Pilih ' + (type === 'wip' ? 'WIP' : 'bahan') + '</option>' +
      entries.map(function (entry) {
        const name = type === 'wip' ? entry.nama_wip : entry.nama_barang;
        return '<option value="' + escapeHtml(entry.id) + '" ' +
          (String(entry.id) === String(selectedId || '') ? 'selected' : '') + '>' + escapeHtml(name) + '</option>';
      }).join('');
  }

function findComponent(type, id) {
    if (!id) return null;
    const entries = type === 'wip' ? wips() : materials();
    return entries.find(function (entry) { return String(entry.id) === String(id); }) || null;
  }

  function componentSearchOptions(query) {
    const q = String(query || '').trim().toLocaleLowerCase('id-ID');
    const materialMatches = materials().filter(function (item) { return String(item.nama_barang || '').toLocaleLowerCase('id-ID').includes(q); }).map(function (item) { return { id:item.id, type:'material', name:item.nama_barang, label:'Barang' }; });
    const wipMatches = wips().filter(function (item) { return String(item.nama_wip || '').toLocaleLowerCase('id-ID').includes(q); }).map(function (item) { return { id:item.id, type:'wip', name:item.nama_wip, label:'WIP' }; });
    return materialMatches.concat(wipMatches).map(function (entry) {
      return '<button type="button" class="menu-component-option" data-menu-component-option="' + escapeHtml(entry.id) + '" data-type="' + entry.type + '" data-name="' + escapeHtml(entry.name) + '"><span>' + escapeHtml(entry.name) + '</span><small>' + entry.label + '</small></button>';
    }).join('') || '<div class="menu-component-empty">Tidak ditemukan</div>';
  }

  function renderComponentOptions(row, query) {
    const dropdown = row.querySelector('[data-menu-component-options]');
    if (!dropdown) return;
    dropdown.innerHTML = componentSearchOptions(query);
    dropdown.hidden = !String(query || '').trim();
  }

  function getComponentUnit(type, selectedId) {
    if (type === 'wip') {
      const wip = root.WipService.findWip(selectedId);
      return wip ? (wip.satuan_hasil || '') : '';
    }
    const item = root.MasterDataService.findItem(selectedId);
    return item ? (item.satuan_dasar || '') : '';
  }
  function recipeRowHtml(line) {
    const type = line && line.component_type === 'wip' ? 'wip' : 'material';
    const selectedId = type === 'wip' ? line && line.component_wip_id : line && line.item_id;
    const selected = findComponent(type, selectedId);
    const selectedName = selected ? (type === 'wip' ? selected.nama_wip : selected.nama_barang) : '';
    return '<div class="menu-recipe-row" data-menu-recipe-row>' +
      '<input type="hidden" data-menu-type value="' + type + '">' + '<div class="menu-recipe-type" data-menu-recipe-type>' + (type === 'wip' ? 'WIP' : 'Barang') + '</div>' +
      '<div class="menu-field menu-component-search"><input type="search" data-menu-component-search autocomplete="off" placeholder="Cari item" value="' + escapeHtml(selectedName) + '" aria-label="Cari item"><select data-menu-component hidden aria-hidden="true" tabindex="-1">' + componentOptions(type, selectedId) + '</select><div class="menu-component-options" data-menu-component-options hidden></div></div>' +
      '<label class="menu-field"><input data-menu-qty type="number" min="0.000001" step="any" inputmode="decimal" placeholder="Jumlah" aria-label="Jumlah per porsi" value="' + escapeHtml(line && line.qty_input != null ? line.qty_input : '') + '"></label>' +
      '<input type="hidden" data-menu-unit value="' + escapeHtml(getComponentUnit(type, selectedId)) + '">' + '<div class="menu-unit-display" data-menu-unit-display>' + escapeHtml(getComponentUnit(type, selectedId) || '—') + '</div></div>';
  }

  function initialRecipeRows(lines) {
    const rows = Array.isArray(lines) ? lines.slice() : [];
    while (rows.length < 25) rows.push(null);
    return rows.map(recipeRowHtml).join('');
  }

  function getRecipeRows() {
    return Array.from(root.document.querySelectorAll('[data-menu-recipe-row]')).map(function (row) {
      const type = row.querySelector('[data-menu-type]').value;
      const componentId = row.querySelector('[data-menu-component]').value;
      return {
        component_type: type,
        item_id: type === 'material' ? componentId : null,
        component_wip_id: type === 'wip' ? componentId : null,
        qty_input: row.querySelector('[data-menu-qty]').value,
        unit_input: row.querySelector('[data-menu-unit]').value
      };
    }).filter(function (line) {
      return Boolean(line.item_id || line.component_wip_id || String(line.qty_input || '').trim());
    });
  }

  function refreshRowUnits(row) {
    const type = row.querySelector('[data-menu-type]').value;
    const id = row.querySelector('[data-menu-component]').value;
    const unit = getComponentUnit(type, id);
    row.querySelector('[data-menu-unit]').value = unit;
    row.querySelector('[data-menu-unit-display]').textContent = unit || '—';
  }

  function openMenuForm(id) {
    const existing = id ? root.MenuService.findMenu(id) : null;
    if (id && !existing) return notify('Menu tidak ditemukan. Muat ulang daftar.');
    const lines = existing ? root.MenuService.getLines(id) : [];
    const html = '<div class="menu-sheet"><div class="menu-sheet-heading"><div><span class="menu-eyebrow">COGS MENU</span><h2>' +
      (existing ? 'Edit menu' : 'Tambah menu') + '</h2></div><button type="button" class="menu-close" data-menu-action="close" aria-label="Tutup">×</button></div>' +
      '<form id="menuForm" novalidate><input type="hidden" name="menuId" value="' + escapeHtml(existing ? existing.id : '') + '">' +
      '<label class="menu-field flt"><span class="flt-label">Nama menu *</span><input name="menuName" aria-label="Nama menu" type="text" maxlength="120" required placeholder=" " value="' + escapeHtml(existing ? existing.nama_menu : '') + '"></label>' +
      '<label class="menu-field flt"><span class="flt-label">Harga jual per porsi *</span><input name="menuSellingPrice" aria-label="Harga jual per porsi" type="number" min="0" step="any" inputmode="decimal" required placeholder=" " value="' + escapeHtml(existing ? existing.harga_jual : '') + '"></label>' +
      '<section class="menu-recipe-section"><div class="menu-recipe-heading"><div><b>Komposisi per porsi</b><small>Isi jenis item, nama item, jumlah, dan satuannya.</small></div></div>' +
      '<div class="menu-recipe-labels"><span>JENIS ITEM</span><span>ITEM</span><span>JUMLAH</span><span>SATUAN</span><span></span></div>' +
      '<div id="menuRecipeRows">' + initialRecipeRows(lines) + '</div>' +
      '</section>' +
      '<p class="menu-form-note">HPP menu adalah total biaya seluruh komponen dalam satu porsi. Margin dihitung dari harga jual dibanding HPP.</p>' +
      '<div class="menu-sheet-actions menu-recipe-actions"><button type="button" class="menu-add-row" data-menu-action="add-row">Tambah baris</button><button type="submit" class="menu-save">Simpan</button><button type="button" class="menu-cancel" data-menu-action="close">Batal</button></div></form></div>';
    if (typeof root.openSheet !== 'function') return notify('Komponen popup belum tersedia.');
    root.openSheet(html);
  }

  function renderHppDetails(details, scale, depth, sourceLines) {
    if (!Array.isArray(details) || !details.length) return '<p class="menu-breakdown-empty">Tidak ada rincian komponen.</p>';
    return '<div class="recipe-breakdown-level" style="--recipe-depth:' + depth + '">' +
      details.map(function (line) {
        const quantity = Number(line.qty_base) * scale;
        const cost = Number(line.cost) * scale;
        const isWip = line.component_type === 'wip';
        const sourceLine = (sourceLines || []).find(function (entry) { return String(entry.id) === String(line.line_id); });
        const child = isWip && sourceLine ? root.WipService.findWip(sourceLine.component_wip_id) : null;
        const childHpp = child ? root.WipService.calculateHpp(child.id) : null;
        const childScale = child && childHpp && childHpp.valid && Number(child.hasil_per_batch) > 0
          ? quantity / Number(child.hasil_per_batch) : 0;
        return '<div class="recipe-breakdown-item' + (isWip ? ' is-wip' : '') + '">' +
          '<div class="recipe-breakdown-line"' +
            (isWip && child && childHpp && childHpp.valid
              ? ' data-menu-action="toggle-wip-details" role="button" tabindex="0" aria-expanded="false"'
              : '') + '><div class="recipe-breakdown-name">' +
            '<span>' + (isWip ? 'WIP' : 'Bahan') + '</span><b>' + escapeHtml(line.component_name) + '</b></div>' +
            '<span class="recipe-breakdown-qty">' + number(quantity) + ' ' + escapeHtml(line.unit_base) + '</span>' +
            '<b class="recipe-breakdown-cost">' + money(cost) + '</b></div>' +
          (isWip && child && childHpp && childHpp.valid
            ? '<div class="recipe-breakdown-nested" hidden>' + renderHppDetails(childHpp.details, childScale, depth + 1, root.WipService.getLines(child.id)) + '</div>'
            : '') +
        '</div>';
      }).join('') + '</div>';
  }

  function openMenuBreakdown(menu) {
    const hpp = root.MenuService.calculateHpp(menu.id);
    const details = hpp.valid
      ? '<div class="recipe-breakdown-head"><b>Rincian bahan per porsi</b><span>Biaya tiap komponen</span></div>' +
        renderHppDetails(hpp.details, 1, 0, root.MenuService.getLines(menu.id)) +
        '<div class="recipe-breakdown-summary"><span>Total HPP per porsi</span><b>' + money(hpp.hpp_per_serving) + '</b></div>' +
        '<div class="recipe-breakdown-summary"><span>Harga jual</span><b>' + money(hpp.selling_price) + '</b></div>' +
        '<div class="recipe-breakdown-summary is-margin"><span>Margin kotor · ' + percent(hpp.margin_pct) + '</span><b>' + money(hpp.margin_amount) + '</b></div>'
      : '<p class="menu-breakdown-empty">' + escapeHtml(hpp.reason) + '</p>';
    root.openSheet('<div class="menu-sheet menu-breakdown-sheet"><div class="menu-sheet-heading"><div><span class="menu-eyebrow">RINCIAN HPP</span><h2>' +
      escapeHtml(menu.nama_menu) + '</h2></div><button type="button" class="menu-close" data-menu-action="close" aria-label="Tutup">×</button></div>' +
      '<div class="menu-breakdown">' + details + '</div></div>');
  }

  function cardHtml(menu) {
    const hpp = root.MenuService.calculateHpp(menu.id);
    const status = menu.status === 'active' ? 'Aktif' : 'Nonaktif';
    const hppText = hpp.valid
      ? money(hpp.hpp_per_serving) + (hpp.is_estimated ? ' · Estimasi' : '')
      : 'Belum valid';
    const marginText = hpp.valid
      ? percent(hpp.margin_pct) + ' · ' + money(hpp.margin_amount)
      : '—';
    return '<article class="menu-card">' +
      '<div class="menu-card-heading">' +
        '<div class="menu-card-copy">' +
          '<div class="menu-card-title-row"><h3>' + escapeHtml(menu.nama_menu) + '</h3>' +
          '<span class="menu-status ' + (menu.status === 'active' ? 'is-active' : 'is-inactive') + '">' + status + '</span></div>' +
          '<span class="menu-card-base">Harga per porsi</span>' +
        '</div>' +
        '<div class="menu-card-prices">' +
          '<div><small>Harga jual</small><b>' + money(menu.harga_jual) + '</b></div>' +
          '<div><small>HPP per porsi</small><b class="' + (hpp.valid ? '' : 'is-invalid') + '">' + hppText + '</b></div>' +
        '</div>' +
      '</div>' +
      '<div class="menu-margin"><span>Margin</span><b>' + marginText + '</b></div>' +
      (hpp.valid ? '' : '<p class="menu-invalid-reason">' + escapeHtml(hpp.reason) + '</p>') +
      '<div class="menu-card-footer"><button type="button" class="menu-breakdown-toggle" data-menu-action="show-breakdown" data-menu-id="' + escapeHtml(menu.id) + '">Lihat rincian HPP</button>' +
      '<div class="menu-card-actions">' +
        '<button type="button" class="menu-edit" data-menu-action="edit" data-menu-id="' + escapeHtml(menu.id) + '">Edit</button>' +
        '<button type="button" class="menu-status-action" data-menu-action="toggle-status" data-menu-id="' + escapeHtml(menu.id) + '">' +
        (menu.status === 'active' ? 'Nonaktifkan' : 'Aktifkan') + '</button>' +
      '</div></div>' +
      '</article>';
  }

  function renderPage(page) {
    if (page && page !== 'menus') return;
    const host = getRoot();
    if (!host) return;
    try {
      const counts = root.MenuService.getCounts();
      const items = root.MenuService.listMenus({ status: currentTab, query: searchQuery });
      host.innerHTML = '<div class="menu-page"><button type="button" class="page-back" data-menu-action="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/><path d="M9 12h12"/></svg><span>Master Barang</span></button>' +
        '<div class="menu-page-heading"><div><span class="menu-eyebrow">COST OF GOODS SOLD</span><h1>Menu</h1><p>Susun komposisi per porsi, hitung HPP, dan lihat margin.</p></div></div>' +
        '<div class="menu-count-grid"><div><span>Total menu</span><b>' + counts.total + '</b></div><div><span>Aktif</span><b>' + counts.active + '</b></div><div><span>Nonaktif</span><b>' + counts.inactive + '</b></div></div>' +
        '<div class="md-export-toolbar"><label class="menu-search"><span>⌕</span><input id="menuSearch" type="search" placeholder="Cari nama menu..." value="' + escapeHtml(searchQuery) + '"></label>' +
        '<div class="md-export-toolbar-actions"><div class="menu-filter-row"><button type="button" class="' + (currentTab === 'active' ? 'is-selected' : '') + '" data-menu-action="filter" data-filter="active">Aktif</button>' +
        '<button type="button" class="' + (currentTab === 'inactive' ? 'is-selected' : '') + '" data-menu-action="filter" data-filter="inactive">Nonaktif</button></div>' +
        '<button type="button" class="md-export-button" data-export-excel="menus">Download Excel</button>' +
        '<button class="menu-primary" type="button" data-menu-action="add">+ Tambah menu</button></div></div>' +
        '<div class="menu-list-heading"><h2>' + (currentTab === 'active' ? 'Menu aktif' : 'Menu nonaktif') + '</h2><span>' + items.length + ' menu</span></div>' +
        '<div class="menu-list">' + (items.length ? items.map(cardHtml).join('') : '<div class="menu-empty"><b>' +
          (searchQuery ? 'Menu tidak ditemukan' : 'Belum ada menu') + '</b><p>' +
          (searchQuery ? 'Coba kata pencarian lain.' : 'Tambahkan menu pertama untuk mulai menghitung HPP per porsi.') + '</p></div>') + '</div></div>';
    } catch (error) {
      host.innerHTML = '<div class="menu-page"><div class="menu-empty"><b>Menu belum dapat dibuka</b><p>' +
        escapeHtml(error.message) + '</p><button type="button" data-menu-action="retry">Coba lagi</button></div></div>';
    }
  }

  async function handleSubmit(event) {
    if (event.target.id !== 'menuForm') return;
    event.preventDefault();
    const form = event.target;
    const submitButton = form.querySelector('[type="submit"]');
    if (form.dataset.saving === 'true') return;
    form.dataset.saving = 'true';
    if (submitButton) submitButton.disabled = true;
    try {
      root.MenuService.saveMenu({
        id: form.elements.menuId.value || null,
        nama_menu: form.elements.menuName.value,
        harga_jual: form.elements.menuSellingPrice.value
      }, getRecipeRows());
      const persisted = await root.MasterDataStore.flush();
      if (persisted === false) {
        if (typeof root.closeSheet === 'function') root.closeSheet();
        renderPage('menus');
        return;
      }
      if (typeof root.closeSheet === 'function') root.closeSheet();
      notify('Menu berhasil disimpan.');
      renderPage('menus');
    } catch (error) {
      notify(error.message || 'Menu belum berhasil disimpan.');
    } finally {
      delete form.dataset.saving;
      if (submitButton) submitButton.disabled = false;
    }
  }

  async function handleClick(event) {
    const option = event.target.closest('[data-menu-component-option]');
    if (option) {
      const row = option.closest('[data-menu-recipe-row]');
      const select = row && row.querySelector('[data-menu-component]');
      const search = row && row.querySelector('[data-menu-component-search]');
      if (select && search) {
        const type = option.dataset.type === 'wip' ? 'wip' : 'material';
        row.querySelector('[data-menu-type]').value = type;
        row.querySelector('[data-menu-recipe-type]').textContent = type === 'wip' ? 'WIP' : 'Barang';
        select.innerHTML = componentOptions(type, option.dataset.menuComponentOption);
        select.value = option.dataset.menuComponentOption;
        search.value = option.dataset.name || option.textContent;
        row.querySelector('[data-menu-component-options]').hidden = true;
        refreshRowUnits(row);
      }
      return;
    }
    const button = event.target.closest('[data-menu-action]');
    if (!button) return;
    const action = button.dataset.menuAction;
    const id = button.dataset.menuId;
    if (action === 'toggle-wip-details') {
      const item = button.closest('.recipe-breakdown-item');
      const nested = item && item.querySelector(':scope > .recipe-breakdown-nested');
      if (nested) {
        const opening = nested.hidden || nested.classList.contains('is-closing');
        nested.classList.remove('is-opening', 'is-closing');
        if (opening) {
          nested.hidden = false;
          nested.classList.add('is-opening');
          button.setAttribute('aria-expanded', 'true');
        } else {
          nested.classList.add('is-closing');
          button.setAttribute('aria-expanded', 'false');
        }
      }
      return;
    }
    if (action === 'show-breakdown') {
      const menu = root.MenuService.findMenu(id);
      if (menu) openMenuBreakdown(menu);
      return;
    }
    if (action === 'add') openMenuForm(null);
    if (action === 'edit') openMenuForm(id);
    if (action === 'close' && typeof root.closeSheet === 'function') root.closeSheet();
    if (action === 'back') {
      if (typeof root.go === 'function') root.go('master-items');
    }
    if (action === 'add-row') {
      const host = root.document.getElementById('menuRecipeRows');
      if (host) host.insertAdjacentHTML('beforeend', recipeRowHtml(null));
    }
    if (action === 'remove-row') {
      const host = root.document.getElementById('menuRecipeRows');
      if (host && host.querySelectorAll('[data-menu-recipe-row]').length > 1) button.closest('[data-menu-recipe-row]')?.remove();
      else notify('Komposisi menu minimal harus memiliki satu komponen.');
    }
    if (action === 'filter') {
      currentTab = button.dataset.filter === 'inactive' ? 'inactive' : 'active';
      renderPage('menus');
    }
    if (action === 'toggle-status') {
      const menu = root.MenuService.findMenu(id);
      if (!menu) return notify('Menu tidak ditemukan.');
      const next = menu.status === 'active' ? 'inactive' : 'active';
      if (!root.confirm((next === 'inactive' ? 'Nonaktifkan ' : 'Aktifkan kembali ') + menu.nama_menu + '?')) return;
      button.disabled = true;
      try {
        root.MenuService.setMenuStatus(id, next);
        const persisted = await root.MasterDataStore.flush();
        if (persisted === false) {
          renderPage('menus');
          return;
        }
        renderPage('menus');
        notify(next === 'inactive' ? 'Menu dinonaktifkan.' : 'Menu diaktifkan.');
      } catch (error) { notify(error.message); }
      finally { button.disabled = false; }
    }
    if (action === 'retry') renderPage('menus');
    if (action === 'nav') {
      if (typeof root.closeMenu === 'function') root.closeMenu();
      if (typeof root.go === 'function') root.go('menus');
    }
  }

  function handleInput(event) {
    if (event.target.matches('[data-menu-component-search]')) {
      const row = event.target.closest('[data-menu-recipe-row]');
      if (row) {
        row.querySelector('[data-menu-component]').value = '';
        row.querySelector('[data-menu-unit]').value = '';
        row.querySelector('[data-menu-unit-display]').textContent = '—';
        renderComponentOptions(row, event.target.value);
      }
      return;
    }
    if (event.target.id === 'menuSearch') {
      searchQuery = event.target.value;
      const cursor = event.target.selectionStart;
      renderPage('menus');
      const input = root.document.getElementById('menuSearch');
      if (input) { input.focus(); input.setSelectionRange(cursor, cursor); }
    }
  }

  function handleChange(event) {
    const target = event.target;
    if (target.matches('[data-menu-component]')) {
      const row = target.closest('[data-menu-recipe-row]');
      if (!row) return;
      refreshRowUnits(row);
    }
  }

  function init() {
    root.document.addEventListener('click', handleClick);
    root.document.addEventListener('animationend', function (event) {
      const nested = event.target.closest('.recipe-breakdown-nested');
      if (!nested) return;
      if (event.animationName === 'recipe-wip-collapse') {
        nested.hidden = true;
        nested.classList.remove('is-closing');
      } else if (event.animationName === 'recipe-wip-expand') {
        nested.classList.remove('is-opening');
      }
    });
    root.document.addEventListener('keydown', function (event) {
      const row = event.target.closest('[data-menu-action="toggle-wip-details"]');
      if (!row || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      row.click();
    });
    root.document.addEventListener('submit', handleSubmit);
    root.document.addEventListener('input', handleInput);
    root.document.addEventListener('change', handleChange);
  }

  root.MenuUI = { init: init, renderPage: renderPage };
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})(window);
