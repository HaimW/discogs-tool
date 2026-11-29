// ============ Store View ============

var _storeFilters = { q: '', status: '', batchId: null };
var _storeItemsCache = [];
// Release ids in the table as last drawn (filters applied), for bulk refresh.
var _storeVisibleIds = [];
// A running bulk price refresh: { done, total, stop } or null.
var _storeBulk = null;

// ---- Main render ----

function renderStore() {
    var tok = startViewRender('store');
    return endViewRender(tok, Promise.all([
        dbGetAll('releases'),
        dbGetAll('store_items'),
        dbGetAll('store_batches')
    ]).then(function (res) {
        if (!viewRenderIsCurrent(tok)) return;
        var releases = res[0];
        var storeItems = res[1];
        var batches = res[2];

        _storeItemsCache = storeItems;

        var releaseMap = {};
        releases.forEach(function (r) { releaseMap[r.id] = r; });

        var batchMap = {};
        batches.forEach(function (b) { batchMap[b.id] = b; });

        var enriched = storeItems.map(function (item) {
            var rel = releaseMap[item.id] || {};
            return {
                id: item.id,
                serial: item.serial || '',
                manual_serial: item.manual_serial || false,
                store_status: item.store_status || 'active',
                sold_date: item.sold_date || null,
                sold_price: item.sold_price || null,
                sold_amount: item.sold_amount,
                sold_currency: item.sold_currency || null,
                batch_id: item.batch_id || null,
                median_price: item.median_price || null,
                median_price_currency: item.median_price_currency || null,
                median_price_updated_at: item.median_price_updated_at || null,
                num_for_sale: item.num_for_sale || 0,
                guide_low: item.guide_low,
                guide_high: item.guide_high,
                guide_currency: item.guide_currency || null,
                guide_for_condition: item.guide_for_condition,
                added_at: item.added_at || '',
                media_condition: rel.media_condition || null,
                sleeve_condition: rel.sleeve_condition || null,
                artist: rel.artist || 'Unknown',
                title: rel.title || 'Unknown',
                year: rel.year || '',
                country: rel.country || '',
                styles: rel.styles || '',
                format: rel.format || '',
                cover_url: rel.cover_url || null
            };
        });

        // Apply filters
        var filtered = enriched;
        var q = _storeFilters.q.toLowerCase();
        if (q) {
            filtered = filtered.filter(function (r) {
                return r.serial.toLowerCase().indexOf(q) !== -1 ||
                    r.artist.toLowerCase().indexOf(q) !== -1 ||
                    r.title.toLowerCase().indexOf(q) !== -1;
            });
        }
        if (_storeFilters.status) {
            filtered = filtered.filter(function (r) { return r.store_status === _storeFilters.status; });
        }
        if (_storeFilters.batchId !== null) {
            filtered = filtered.filter(function (r) { return r.batch_id === _storeFilters.batchId; });
        }

        filtered.sort(function (a, b) { return a.serial.localeCompare(b.serial); });
        _storeVisibleIds = filtered.map(function (r) { return r.id; });
        var refreshable = filtered.filter(function (r) { return r.store_status === 'active'; }).length;
        var soldItems = storeItems.filter(function (i) { return i.store_status === 'sold'; });
        var soldTotals = formatCurrencyTotals(sumByCurrency(soldItems.map(storeSoldMoney)));

        var hasSerials = storeItems.length > 0;
        var serializeBtnLabel = hasSerials ? 'Serialize New Records' : 'Serialize Collection';

        var html = '';

        // ---- Header ----
        html += '<div class="store-header">';
        html += '<div class="store-title-row">';
        html += '<div class="collection-stats"><h1>Store</h1>';
        html += '<span class="stat-count">' + storeItems.length + ' serialized · ' +
            soldItems.length + ' sold' + (soldTotals ? ' · ' + escHtml(soldTotals) + ' taken' : '') + '</span>';
        html += '</div>';
        html += '<div class="store-header-actions">';
        html += '<button class="btn btn-primary"' + act('click', 'storeSerializePreview') + '>' + serializeBtnLabel + '</button>';
        if (_storeBulk) {
            html += '<button class="btn" id="store-bulk-btn"' + act('click', 'storeStopBulkRefresh') + '>Stop (' +
                _storeBulk.done + '/' + _storeBulk.total + ')</button>';
        } else if (refreshable) {
            html += '<button class="btn" id="store-bulk-btn"' + act('click', 'storeRefreshAllPrices') +
                ' title="Fetch the lowest price of every active record in the table below">Refresh ' +
                refreshable + ' price' + (refreshable === 1 ? '' : 's') + '</button>';
        }
        html += '<button class="btn"' + act('click', 'storePrintAll') + '>Print All</button>';
        html += '</div>';
        html += '</div>';

        // Search bar
        html += '<div class="search-bar" style="margin-top:12px;">';
        html += '<input type="text" class="search-input" id="store-search-input" placeholder="Search serial, artist or title..." ' +
            'value="' + escHtml(_storeFilters.q) + '"' +
            act('input', 'storeSetFilter', ['q', ACT_VALUE]) + '>';
        if (_storeFilters.q) {
            html += '<button class="btn btn-clear"' + act('click', 'storeSetFilter', ['q', '']) + '>Clear</button>';
        }
        html += '</div>';
        html += '</div>';

        // ---- Status filter pills ----
        html += '<div class="genre-pills" style="margin-top:16px;">';
        html += '<span class="filter-label">Status:</span>';
        html += '<span class="genre-pill' + (!_storeFilters.status ? ' active' : '') + '"' + act('click', 'storeSetFilter', ['status', '']) + '>All</span>';
        html += '<span class="genre-pill' + (_storeFilters.status === 'active' ? ' active' : '') + '"' + act('click', 'storeSetFilter', ['status', 'active']) + '>Active</span>';
        html += '<span class="genre-pill' + (_storeFilters.status === 'sold' ? ' active' : '') + '"' + act('click', 'storeSetFilter', ['status', 'sold']) + '>Sold</span>';
        html += '</div>';

        // ---- Batches section ----
        html += '<div class="store-batches-section">';
        html += '<div class="store-section-hd">';
        html += '<span class="store-section-title">Batches</span>';
        html += '<button class="btn btn-sm"' + act('click', 'storeNewBatchPrompt') + '>+ New Batch</button>';
        html += '</div>';

        if (batches.length === 0) {
            html += '<p class="store-batches-empty">No batches yet. Create a batch to group records for a selling event.</p>';
        } else {
            html += '<div class="store-batch-list">';
            if (_storeFilters.batchId !== null) {
                html += '<span class="batch-tag batch-tag-active"' + act('click', 'storeSetFilter', ['batchId', null]) + '>All Inventory ×</span>';
            } else {
                html += '<span class="batch-tag"' + act('click', 'storeSetFilter', ['batchId', null]) + '>All Inventory</span>';
            }
            batches.forEach(function (b) {
                var count = storeItems.filter(function (i) { return i.batch_id === b.id; }).length;
                var isActive = _storeFilters.batchId === b.id;
                html += '<span class="batch-tag' + (isActive ? ' batch-tag-active' : '') + '"' + act('click', 'storeSetFilter', ['batchId', b.id]) + '>' +
                    escHtml(b.name) + ' <span class="batch-count">' + count + '</span></span>';
                html += '<button class="btn btn-sm"' + act('click', 'storePrintBatch', [b.id, b.name]) + ' title="Print batch">Print</button>';
                html += '<button class="btn btn-sm btn-danger"' + act('click', 'storeDeleteBatchConfirm', [b.id, b.name]) + ' title="Delete batch">&times;</button>';
            });
            html += '</div>';
        }
        html += '</div>';

        // ---- Inventory table ----
        html += '<div class="store-inventory">';

        if (storeItems.length === 0 && releases.length === 0) {
            html += '<div class="empty-state">' +
                '<div class="vinyl-icon-huge">&#9898;</div>' +
                '<p class="empty-title">Nothing to serialize yet</p>' +
                '<p class="empty-subtitle">Sync your Discogs collection first; then serialize it to give every record a permanent serial number.</p>' +
                '<button class="btn btn-primary btn-large"' + act('click', 'startSync') + '><span class="sync-icon">&#8635;</span> Sync Collection</button>' +
                '</div>';
        } else if (storeItems.length === 0) {
            html += '<div class="empty-state">' +
                '<div class="vinyl-icon-huge">&#9898;</div>' +
                '<p class="empty-title">No records serialized yet</p>' +
                '<p class="empty-subtitle">Click "Serialize Collection" to assign permanent serial numbers to your records.</p>' +
                '<button class="btn btn-primary btn-large"' + act('click', 'storeSerializePreview') + '>Serialize Collection</button>' +
                '</div>';
        } else if (filtered.length === 0) {
            html += '<div class="empty-state"><p class="empty-title">No records match your filters</p>' +
                '<p class="empty-subtitle">Adjust the search, status or batch, or clear them to see the whole inventory.</p>' +
                '<button class="btn btn-primary"' + act('click', 'storeClearFilters') + '>Clear Filters</button></div>';
        } else {
            html += '<div class="store-table-wrap"><table class="store-table">';
            html += '<thead><tr>' +
                '<th>Serial</th><th>Artist</th><th>Title</th><th>Year</th>' +
                '<th>Country</th><th>Style</th><th>Format</th><th title="Media / sleeve, from your Discogs collection">Condition</th>' +
                '<th>Price</th><th>Status</th><th>Batch</th><th>Actions</th>' +
                '</tr></thead><tbody>';

            filtered.forEach(function (r) {
                var batchName = (r.batch_id && batchMap[r.batch_id]) ? batchMap[r.batch_id].name : '';
                var statusHtml = r.store_status === 'sold'
                    ? '<span class="badge-sold">SOLD</span>' +
                      (r.sold_date ? '<span class="sold-detail">' + r.sold_date.slice(0, 10) + '</span>' : '') +
                      (_storeSoldText(r) ? '<span class="sold-detail">' + escHtml(_storeSoldText(r)) + '</span>' : '')
                    : '<span class="badge-active">Active</span>';

                var priceHtml = _storePriceCellHtml(r);

                html += '<tr class="store-row' + (r.store_status === 'sold' ? ' store-row-sold' : '') + '">';

                // Serial cell with inline edit
                html += '<td id="serial-cell-' + r.id + '" class="serial-cell">' +
                    '<span class="serial-number' + (r.manual_serial ? ' serial-manual' : '') + '">' + escHtml(r.serial) + '</span>' +
                    '<button class="btn-icon" title="Edit serial"' + act('click', 'storeBeginEditSerial', [r.id, r.serial]) + '>✎</button>' +
                    '</td>';

                html += '<td class="td-artist">' + escHtml(r.artist) + '</td>';
                html += '<td class="td-title">' + escHtml(r.title) + '</td>';
                html += '<td>' + escHtml(String(r.year || '—')) + '</td>';
                html += '<td>' + escHtml(r.country || '—') + '</td>';
                html += '<td class="td-style">' + escHtml(r.styles || '—') + '</td>';
                html += '<td>' + escHtml(r.format || '—') + '</td>';
                html += '<td class="td-cond">' + _storeConditionHtml(r) + '</td>';
                html += '<td id="median-cell-' + r.id + '" class="td-price">' + priceHtml + '</td>';
                html += '<td>' + statusHtml + '</td>';

                // Batch cell
                html += '<td class="td-batch">';
                if (batchName) {
                    html += '<span class="batch-tag-sm">' + escHtml(batchName) + '</span> ';
                }
                html += '<button class="btn-icon" title="Assign batch"' + act('click', 'storeAssignBatchModal', [r.id, r.batch_id || null]) + '>+</button>';
                html += '</td>';

                // Actions
                html += '<td class="td-actions">';
                html += '<a class="btn btn-sm" href="https://www.discogs.com/release/' + r.id + '" target="_blank" rel="noopener" title="Open on Discogs">↗</a>';
                html += '<button class="btn btn-sm"' + act('click', 'storeRefreshPrice', [r.id]) + ' title="Refresh price">$ ↺</button>';
                html += '<button class="btn btn-sm"' + act('click', 'storePriceGuide', [r.id]) + ' title="Price suggestions by condition">$ Guide</button>';
                if (r.store_status === 'active') {
                    html += '<button class="btn btn-sm btn-sold"' + act('click', 'storeMarkSoldModal', [r.id]) + ' title="Mark as sold">Sold</button>';
                } else {
                    html += '<button class="btn btn-sm"' + act('click', 'storeUnsell', [r.id]) + ' title="Undo the sale: back to active">Unsell</button>';
                }
                html += '<button class="btn btn-sm btn-danger"' + act('click', 'storeRemoveConfirm', [r.id, r.serial, r.artist, r.title]) + ' title="Remove from store…">&times;</button>';
                html += '</td>';

                html += '</tr>';
                html += '<tr id="store-price-row-' + r.id + '" style="display:none;">' +
                    '<td colspan="12" class="store-price-cell">' +
                    '<div id="store-price-panel-' + r.id + '" class="wl-price-panel"></div>' +
                    '</td></tr>';
            });

            html += '</tbody></table></div>';
        }

        html += '</div>'; // .store-inventory

        // Search filters as you type, and every keystroke redraws the view.
        // Hand focus and the caret back to the new search box, or typing
        // stops after one letter.
        var prev = document.activeElement;
        var refocus = prev && prev.id === 'store-search-input'
            ? { start: prev.selectionStart, end: prev.selectionEnd } : null;
        document.getElementById('app').innerHTML = html;
        if (refocus) {
            var input = document.getElementById('store-search-input');
            if (input) {
                input.focus();
                try { input.setSelectionRange(refocus.start, refocus.end); } catch (e) { /* not a text input */ }
            }
        }
    }));
}

// ---- Filter helpers ----

function storeSetFilter(key, value) {
    _storeFilters[key] = value;
    renderStore();
}

function storeClearFilters() {
    _storeFilters = { q: '', status: '', batchId: null };
    renderStore();
}

// ---- Modal helpers ----

function _showModal(html) {
    var existing = document.getElementById('store-modal');
    if (existing) existing.remove();
    var overlay = document.createElement('div');
    overlay.id = 'store-modal';
    overlay.className = 'store-modal-overlay';
    overlay.innerHTML = '<div class="store-modal">' + html + '</div>';
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) _closeModal();
    });
    document.body.appendChild(overlay);
}

function _closeModal() {
    var m = document.getElementById('store-modal');
    if (m) m.remove();
}

// ---- Serialize ----

function storeSerializePreview() {
    Promise.all([dbGetAll('releases'), dbGetAll('store_items')]).then(function (res) {
        var releases = res[0];
        var storeItems = res[1];
        var serializedIds = {};
        storeItems.forEach(function (s) { serializedIds[s.id] = true; });
        var toSerialize = releases.filter(function (r) { return !serializedIds[r.id]; });

        if (toSerialize.length === 0) {
            _showModal(
                '<h2 class="modal-title">Nothing to Serialize</h2>' +
                '<p class="modal-body">All records in your collection already have serial numbers.</p>' +
                '<div class="modal-actions"><button class="btn btn-primary"' + act('click', '_closeModal') + '>OK</button></div>'
            );
            return;
        }

        // Group by prefix for preview
        var prefixCounts = {};
        toSerialize.forEach(function (r) {
            var prefix = getSerialPrefix(r.country);
            prefixCounts[prefix] = (prefixCounts[prefix] || 0) + 1;
        });
        var prefixList = Object.keys(prefixCounts).sort();

        var previewRows = prefixList.map(function (p) {
            var isXX = p === 'XX';
            return '<tr><td class="preview-code">' + escHtml(p) + '</td>' +
                '<td class="preview-count">' + prefixCounts[p] + ' records' + (isXX ? ' <span class="text-dim">(no country data)</span>' : '') + '</td></tr>';
        }).join('');

        var html = '<h2 class="modal-title">Serialize ' + toSerialize.length + ' Records?</h2>';
        html += '<p class="modal-body">Serial numbers will be assigned by country and sorted by release year. Once assigned they are permanent.</p>';
        html += '<table class="preview-table">' + previewRows + '</table>';
        html += '<div class="modal-actions">';
        html += '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>';
        html += '<button class="btn btn-primary"' + act('click', 'storeRunSerialize') + '>Serialize</button>';
        html += '</div>';

        _showModal(html);
    });
}

async function storeRunSerialize() {
    _closeModal();
    showSyncBanner('Serializing collection...');
    var releases = await dbGetAll('releases');
    var storeItems = await dbGetAll('store_items');
    var serializedIds = {};
    storeItems.forEach(function (s) { serializedIds[s.id] = true; });
    var toSerialize = releases
        .filter(function (r) { return !serializedIds[r.id]; })
        .sort(function (a, b) {
            var ya = a.year || 9999;
            var yb = b.year || 9999;
            if (ya !== yb) return ya - yb;
            return (a.artist || '').localeCompare(b.artist || '');
        });

    await runSerialization(toSerialize);
    hideSyncBanner();
    renderStore();
}

// ---- Inline serial edit ----

function storeBeginEditSerial(releaseId, currentSerial) {
    var cell = document.getElementById('serial-cell-' + releaseId);
    if (!cell) return;
    cell.innerHTML =
        '<div class="serial-edit-wrap">' +
        '<input id="serial-input-' + releaseId + '" class="serial-edit-input" ' +
        'value="' + escHtml(currentSerial) + '"' +
        act('input', 'storeValidateSerial', [releaseId]) +
        act('enter', 'storeSaveSerial', [releaseId, currentSerial]) +
        act('escape', 'storeCancelEditSerial', [releaseId, currentSerial]) + '>' +
        '<span id="serial-error-' + releaseId + '" class="serial-error"></span>' +
        '<div class="serial-edit-btns">' +
        '<button class="btn btn-sm btn-primary" id="serial-save-' + releaseId + '"' + act('click', 'storeSaveSerial', [releaseId, currentSerial]) + '>Save</button>' +
        '<button class="btn btn-sm"' + act('click', 'storeCancelEditSerial', [releaseId, currentSerial]) + '>Cancel</button>' +
        '</div></div>';
    var input = document.getElementById('serial-input-' + releaseId);
    input.focus();
    input.select();
}

function storeValidateSerial(releaseId) {
    var input = document.getElementById('serial-input-' + releaseId);
    var error = document.getElementById('serial-error-' + releaseId);
    var saveBtn = document.getElementById('serial-save-' + releaseId);
    if (!input || !error || !saveBtn) return;

    var val = input.value.trim().toUpperCase();
    if (!val) {
        error.textContent = 'Serial cannot be empty.';
        input.classList.add('invalid');
        saveBtn.disabled = true;
        return;
    }
    if (isSerialTaken(val, _storeItemsCache, releaseId)) {
        var owner = _storeItemsCache.find(function (i) {
            return (i.serial || '').toUpperCase().trim() === val && i.id !== releaseId;
        });
        error.textContent = val + ' is already used' + (owner ? ' by ID ' + owner.id : '') + '.';
        input.classList.add('invalid');
        saveBtn.disabled = true;
        return;
    }
    error.textContent = '';
    input.classList.remove('invalid');
    saveBtn.disabled = false;
}

async function storeSaveSerial(releaseId, originalSerial) {
    var input = document.getElementById('serial-input-' + releaseId);
    if (!input) return;
    var val = input.value.trim().toUpperCase();
    if (!val || isSerialTaken(val, _storeItemsCache, releaseId)) return;

    var item = await dbGet('store_items', releaseId);
    if (!item) return;
    item.serial = val;
    item.manual_serial = (val !== originalSerial.toUpperCase()) ? true : item.manual_serial;
    await dbPut('store_items', item);

    var cached = _storeItemsCache.find(function (i) { return i.id === releaseId; });
    if (cached) { cached.serial = val; cached.manual_serial = item.manual_serial; }

    renderStore();
}

function storeCancelEditSerial(releaseId, originalSerial) {
    var manualFlag = (_storeItemsCache.find(function (i) { return i.id === releaseId; }) || {}).manual_serial;
    var cell = document.getElementById('serial-cell-' + releaseId);
    if (!cell) return;
    cell.innerHTML =
        '<span class="serial-number' + (manualFlag ? ' serial-manual' : '') + '">' + escHtml(originalSerial) + '</span>' +
        '<button class="btn-icon" title="Edit serial"' + act('click', 'storeBeginEditSerial', [releaseId, originalSerial]) + '>✎</button>';
}

// ---- Condition ----

// "VG+ / VG" (media / sleeve), full grades in the tooltip; a dash when the
// collection copy has no grade (set it on Discogs, then re-sync).
function _storeConditionText(r) {
    var m = conditionShort(r.media_condition), sl = conditionShort(r.sleeve_condition);
    if (!m && !sl) return '';
    return (m || '—') + ' / ' + (sl || '—');
}

function _storeConditionHtml(r) {
    var text = _storeConditionText(r);
    if (!text) return '<span class="text-dim" title="No condition set in your Discogs collection">—</span>';
    var full = 'Media: ' + (r.media_condition || '—') + '\nSleeve: ' + (r.sleeve_condition || '—');
    return '<span title="' + escHtml(full) + '">' + escHtml(text) + '</span>';
}

// ---- Price range refresh ----

function _formatPriceRange(low, high, currency) {
    var curr = currency || '';
    var str = curr + ' ' + Number(low).toFixed(2);
    if (high != null && high > low) str += ' – ' + Number(high).toFixed(2);
    return str.trim();
}

// The Min Price cell. A fetched release with nothing for sale has no price;
// it says so instead of showing the same dash as a never-fetched one.
function _storePriceCellHtml(r) {
    var when = r.median_price_updated_at
        ? ' title="Checked ' + escHtml(r.median_price_updated_at.slice(0, 10)) + '"' : '';
    var html;
    if (r.median_price != null) {
        html = '<span' + when + '>' +
            escHtml(_formatPriceRange(r.median_price, null, r.median_price_currency)) + '</span>';
    } else if (r.median_price_updated_at) {
        var n = r.num_for_sale || 0;
        html = '<span class="text-dim"' + when + '>' + (n > 0 ? n + ' for sale, no price' : 'None for sale') + '</span>';
    } else {
        return '<span class="text-dim">—</span>';
    }
    var guide = _storeGuideText(r);
    if (guide) {
        html += '<span class="sold-detail" title="Discogs price suggestions, Poor to Mint' +
            (r.guide_for_condition != null ? '; the second figure is for this copy\'s media grade' : '') +
            '">Guide ' + escHtml(guide) + '</span>';
    }
    return html;
}

// "USD 4.00 – 38.00 (VG+ 18.50)", or '' when no guide was fetched.
function _storeGuideText(r) {
    if (r.guide_low == null) return '';
    var text = _formatPriceRange(r.guide_low, r.guide_high, r.guide_currency);
    if (r.guide_for_condition != null) {
        text += ' (' + conditionShort(r.media_condition) + ' ' + Number(r.guide_for_condition).toFixed(2) + ')';
    }
    return text;
}

// Saves price fields on a store item (DB and cache) and redraws its cell.
async function _storeSavePriceFields(releaseId, fields, rel) {
    var item = await dbGet('store_items', releaseId);
    if (item) {
        Object.assign(item, fields);
        await dbPut('store_items', item);
    }
    var cached = _storeItemsCache.find(function (i) { return i.id === releaseId; });
    if (cached) Object.assign(cached, fields);
    var cell = document.getElementById('median-cell-' + releaseId);
    if (cell) {
        cell.innerHTML = _storePriceCellHtml(Object.assign({}, cached || item || {}, fields, {
            media_condition: rel ? rel.media_condition : null
        }));
    }
}

// Fetches one release's lowest price, saves it, redraws its cell; then its
// price guide. Throws when the lowest-price request fails (the cell then
// reads Error); a failed guide request only logs and keeps the old guide.
async function _storeFetchPrice(releaseId, config) {
    var cell = document.getElementById('median-cell-' + releaseId);
    if (cell) cell.innerHTML = '<span class="text-dim">...</span>';
    var rel = await dbGet('releases', releaseId);
    try {
        // Authenticated /marketplace/stats: the preflight is accepted (checked
        // 2026-10-13), and unlike /releases/{id} — whose lowest_price is a bare
        // USD number — it returns { value, currency } in the seller's currency.
        // It has no highest price: the range comes from the price guide below.
        var data = await discogsGet('/marketplace/stats/' + releaseId, config);
        await _storeSavePriceFields(releaseId, {
            median_price: data && data.lowest_price ? data.lowest_price.value : null,
            highest_price: null,
            median_price_currency: data && data.lowest_price ? data.lowest_price.currency : null,
            num_for_sale: (data && data.num_for_sale) || 0,
            median_price_updated_at: new Date().toISOString(),
        }, rel);
    } catch (e) {
        cell = document.getElementById('median-cell-' + releaseId);
        if (cell) cell.innerHTML = '<span class="text-dim" title="' + escHtml(String(e && e.message || e)) + '">Error</span>';
        throw e;
    }

    // Price guide: Discogs' suggested price per grade (Poor..Mint), in your
    // account's seller currency. The API exposes no listing or sales range,
    // so this is the range shown. Needs seller settings on Discogs. No
    // retries: it is optional, and backoff would stall a bulk refresh.
    try {
        var sugg = priceSuggestionSummary(
            await discogsGet('/marketplace/price_suggestions/' + releaseId, config, 0),
            rel && rel.media_condition);
        await _storeSavePriceFields(releaseId, {
            guide_low: sugg ? sugg.low : null,
            guide_high: sugg ? sugg.high : null,
            guide_currency: sugg ? sugg.currency : null,
            guide_for_condition: sugg ? sugg.for_condition : null,
        }, rel);
    } catch (e) {
        console.warn('Price guide unavailable for ' + releaseId + ':', e);
    }
}

async function storeRefreshPrice(releaseId) {
    try {
        await _storeFetchPrice(releaseId, await getConfig());
    } catch (e) {
        showToast('Price refresh failed: ' + (e && e.message || e), 'error');
        console.error('storeRefreshPrice error:', e);
    }
}

// Refreshes every active record in the table as filtered, one request at a
// time (discogsGet paces them to the rate limit). Stop ends it after the
// request in flight.
async function storeRefreshAllPrices() {
    if (_storeBulk) return;
    var ids = _storeVisibleIds.filter(function (id) {
        var it = _storeItemsCache.find(function (i) { return i.id === id; });
        return it && (it.store_status || 'active') === 'active';
    });
    if (!ids.length) return;
    var bulk = _storeBulk = { done: 0, total: ids.length, failed: 0, stop: false };
    _storeUpdateBulkButton();
    try {
        var config = await getConfig();
        for (var i = 0; i < ids.length && !bulk.stop; i++) {
            try {
                await _storeFetchPrice(ids[i], config);
            } catch (e) {
                bulk.failed++;
                console.error('storeRefreshAllPrices: release ' + ids[i], e);
            }
            bulk.done++;
            _storeUpdateBulkButton();
        }
    } finally {
        _storeBulk = null;
    }
    var msg = 'Prices refreshed: ' + (bulk.done - bulk.failed) + ' of ' + bulk.total +
        (bulk.failed ? ', ' + bulk.failed + ' failed' : '') + (bulk.stop ? ' (stopped)' : '');
    showToast(msg, bulk.failed ? 'error' : 'success');
    if (_currentView === 'store') renderStore();
}

function storeStopBulkRefresh() {
    if (_storeBulk) _storeBulk.stop = true;
    var btn = document.getElementById('store-bulk-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Stopping…'; }
}

function _storeUpdateBulkButton() {
    var btn = document.getElementById('store-bulk-btn');
    if (!btn || !_storeBulk || _storeBulk.stop) return;
    btn.textContent = 'Stop (' + _storeBulk.done + '/' + _storeBulk.total + ')';
    btn.setAttribute('data-on-click', 'storeStopBulkRefresh');
}

// ---- Price guide (condition-based suggestions) ----

function storePriceGuide(releaseId) {
    var row = document.getElementById('store-price-row-' + releaseId);
    var panel = document.getElementById('store-price-panel-' + releaseId);
    if (!row || !panel) return;

    if (row.style.display !== 'none') {
        row.style.display = 'none';
        return;
    }

    panel.innerHTML = '<div class="wl-price-loading">Loading price guide…</div>';
    row.style.display = '';

    getConfig().then(function (config) {
        discogsGet('/marketplace/price_suggestions/' + releaseId, config)
            .then(function (data) {
                var conditions = [
                    'Mint (M)', 'Near Mint (NM or M-)', 'Very Good Plus (VG+)',
                    'Very Good (VG)', 'Good Plus (G+)', 'Good (G)', 'Fair (F)', 'Poor (P)'
                ];
                var html = '<div class="wl-price-table">';
                html += '<div class="wl-price-header">Price Guide by Condition</div>';
                var hasData = false;
                conditions.forEach(function (cond) {
                    var entry = data[cond];
                    if (!entry || !entry.value) return;
                    hasData = true;
                    html += '<div class="wl-price-row">';
                    html += '<span class="wl-price-cond">' + escHtml(cond.split('(')[0].trim()) + '</span>';
                    html += '<span class="wl-price-val">' + escHtml(entry.currency || '') + ' ' + Number(entry.value).toFixed(2) + '</span>';
                    html += '</div>';
                });
                if (!hasData) html += '<div class="wl-price-empty">No price suggestions available for this release.</div>';
                html += '</div>';
                panel.innerHTML = html;
            })
            .catch(function () {
                panel.innerHTML = '<div class="wl-price-empty">Could not load price guide.</div>';
            });
    });
}

// ---- Mark as sold ----

var STORE_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CHF', 'SEK', 'NZD', 'MXN', 'BRL', 'ZAR', 'ILS'];

// The sale as shown in the table: "USD 25.00", or older free text as typed.
function _storeSoldText(r) {
    var m = storeSoldMoney(r);
    if (m && typeof r.sold_amount === 'number') return formatCurrencyTotals([m]);
    return r.sold_price || '';
}

function storeMarkSoldModal(releaseId) {
    var item = _storeItemsCache.find(function (i) { return i.id === releaseId; });
    if (!item) return;
    var today = new Date().toISOString().slice(0, 10);
    var cur = item.median_price_currency || 'USD';
    var list = STORE_CURRENCIES.indexOf(cur) === -1 ? [cur].concat(STORE_CURRENCIES) : STORE_CURRENCIES;
    var opts = list.map(function (c) {
        return '<option value="' + escHtml(c) + '"' + (c === cur ? ' selected' : '') + '>' + escHtml(c) + '</option>';
    }).join('');
    var html =
        '<h2 class="modal-title">Mark as Sold</h2>' +
        '<p class="modal-body"><strong>' + escHtml(item.serial) + '</strong></p>' +
        '<div class="modal-form">' +
        '<label class="form-label" for="sold-date-input">Sold date</label>' +
        '<input id="sold-date-input" class="form-input" type="date" value="' + today + '">' +
        '<label class="form-label" for="sold-amount-input" style="margin-top:12px;">Price (optional)</label>' +
        '<div class="sold-price-row">' +
        '<select id="sold-currency-input" class="form-input" aria-label="Currency">' + opts + '</select>' +
        '<input id="sold-amount-input" class="form-input" type="number" min="0" step="0.01" inputmode="decimal" placeholder="25.00"' +
        act('enter', 'storeConfirmSold', [releaseId]) + '>' +
        '</div>' +
        '</div>' +
        '<div class="modal-actions">' +
        '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>' +
        '<button class="btn btn-primary"' + act('click', 'storeConfirmSold', [releaseId]) + '>Mark as Sold</button>' +
        '</div>';
    _showModal(html);
}

async function storeConfirmSold(releaseId) {
    var dateInput = document.getElementById('sold-date-input');
    var amountInput = document.getElementById('sold-amount-input');
    var currencyInput = document.getElementById('sold-currency-input');
    var soldDate = (dateInput && dateInput.value) || new Date().toISOString().slice(0, 10);
    var raw = amountInput ? amountInput.value.trim() : '';
    var amount = raw === '' ? null : Number(raw);
    if (amount !== null && (!isFinite(amount) || amount < 0)) {
        if (amountInput) amountInput.setCustomValidity('Enter an amount, e.g. 25.00');
        if (amountInput) amountInput.reportValidity();
        return;
    }
    var currency = currencyInput ? currencyInput.value : '';
    _closeModal();

    var item = await dbGet('store_items', releaseId);
    if (!item) return;
    item.store_status = 'sold';
    item.sold_date = soldDate;
    item.sold_amount = amount;
    item.sold_currency = amount === null ? null : currency;
    // Kept as text too, for backups read by older versions of this page.
    item.sold_price = amount === null ? null : currency + ' ' + amount.toFixed(2);
    await dbPut('store_items', item);
    renderStore();
}

// Undo a sale: the record is active again and the sale is forgotten.
async function storeUnsell(releaseId) {
    var item = await dbGet('store_items', releaseId);
    if (!item) return;
    var was = { sold_date: item.sold_date, sold_price: item.sold_price, sold_amount: item.sold_amount, sold_currency: item.sold_currency };
    item.store_status = 'active';
    item.sold_date = null;
    item.sold_price = null;
    item.sold_amount = null;
    item.sold_currency = null;
    await dbPut('store_items', item);
    showToast(item.serial + ' is active again' + (was.sold_price ? ' (sale of ' + was.sold_price + ' removed)' : ''), 'success');
    renderStore();
}

// ---- Remove from store + collection ----

function storeRemoveConfirm(releaseId, serial, artist, title) {
    var html =
        '<h2 class="modal-title modal-title-danger">Remove Record</h2>' +
        '<p class="modal-body"><strong>' + escHtml(serial) + '</strong> (' + escHtml(artist) + ' — ' + escHtml(title) + ')</p>' +
        '<p class="modal-body"><strong>Remove from store</strong> drops its serial, price, sale and batch; ' +
        'the record stays in your collection and can be serialized again (it gets a new number).</p>' +
        '<p class="modal-body"><strong>Delete everywhere</strong> also deletes it from this app\'s collection, ' +
        'with its videos, tracklist and your BPM/key notes. This cannot be undone.</p>' +
        '<p class="modal-note">Your Discogs account is not affected either way. A re-sync brings a deleted record back, without its serial or notes.</p>' +
        '<div class="modal-actions">' +
        '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>' +
        '<button class="btn"' + act('click', 'storeConfirmRemoveFromStore', [releaseId]) + '>Remove from store</button>' +
        '<button class="btn btn-danger"' + act('click', 'storeConfirmRemove', [releaseId]) + '>Delete everywhere</button>' +
        '</div>';
    _showModal(html);
}

async function storeConfirmRemoveFromStore(releaseId) {
    _closeModal();
    await dbDelete('store_items', releaseId);
    renderStore();
}

async function storeConfirmRemove(releaseId) {
    _closeModal();

    await dbDelete('store_items', releaseId);

    var videos = await dbGetByIndex('videos', 'release_id', releaseId);
    for (var i = 0; i < videos.length; i++) await dbDelete('videos', videos[i].id);

    var tracks = await dbGetByIndex('tracklist', 'release_id', releaseId);
    for (var j = 0; j < tracks.length; j++) await dbDelete('tracklist', tracks[j].id);

    var meta = await dbGetByIndex('track_meta', 'release_id', releaseId);
    for (var k = 0; k < meta.length; k++) await dbDelete('track_meta', meta[k].id);

    await dbDelete('releases', releaseId);
    renderStore();
}

// ---- Batches ----

function storeNewBatchPrompt() {
    var html =
        '<h2 class="modal-title">New Batch</h2>' +
        '<div class="modal-form">' +
        '<label class="form-label">Batch name</label>' +
        '<input id="new-batch-name" class="form-input" type="text" placeholder="e.g. NYC Flea Market May 2026"' +
        act('enter', 'storeCreateBatch') + '>' +
        '</div>' +
        '<div class="modal-actions">' +
        '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>' +
        '<button class="btn btn-primary"' + act('click', 'storeCreateBatch') + '>Create</button>' +
        '</div>';
    _showModal(html);
    setTimeout(function () {
        var input = document.getElementById('new-batch-name');
        if (input) input.focus();
    }, 50);
}

async function storeCreateBatch() {
    var input = document.getElementById('new-batch-name');
    if (!input) return;
    var name = input.value.trim();
    if (!name) return;
    _closeModal();
    await dbPut('store_batches', { name: name, created_at: new Date().toISOString() });
    renderStore();
}

function storeDeleteBatchConfirm(batchId, batchName) {
    var html =
        '<h2 class="modal-title modal-title-danger">Delete Batch</h2>' +
        '<p class="modal-body">Delete batch "<strong>' + escHtml(batchName) + '</strong>"? ' +
        'Records in this batch will be unassigned but not deleted from your store.</p>' +
        '<div class="modal-actions">' +
        '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>' +
        '<button class="btn btn-danger"' + act('click', 'storeConfirmDeleteBatch', [batchId]) + '>Delete Batch</button>' +
        '</div>';
    _showModal(html);
}

async function storeConfirmDeleteBatch(batchId) {
    _closeModal();
    // Unassign all records in this batch
    var items = await dbGetAll('store_items');
    for (var i = 0; i < items.length; i++) {
        if (items[i].batch_id === batchId) {
            items[i].batch_id = null;
            await dbPut('store_items', items[i]);
        }
    }
    await dbDelete('store_batches', batchId);
    if (_storeFilters.batchId === batchId) _storeFilters.batchId = null;
    renderStore();
}

function storeAssignBatchModal(releaseId, currentBatchId) {
    dbGetAll('store_batches').then(function (batches) {
        if (batches.length === 0) {
            _showModal(
                '<h2 class="modal-title">No Batches</h2>' +
                '<p class="modal-body">Create a batch first using the "+ New Batch" button.</p>' +
                '<div class="modal-actions"><button class="btn btn-primary"' + act('click', '_closeModal') + '>OK</button></div>'
            );
            return;
        }
        // A record already in a batch shows that batch; one in none defaults
        // to the newest batch (ids are auto-increment, so the highest).
        var preselect = currentBatchId != null ? currentBatchId
            : batches.reduce(function (m, b) { return b.id > m ? b.id : m; }, -Infinity);
        var opts = '<option value="">— No batch —</option>';
        batches.forEach(function (b) {
            opts += '<option value="' + b.id + '"' + (preselect === b.id ? ' selected' : '') + '>' + escHtml(b.name) + '</option>';
        });
        var html =
            '<h2 class="modal-title">Assign to Batch</h2>' +
            '<div class="modal-form">' +
            '<label class="form-label">Select batch</label>' +
            '<select id="batch-select" class="form-input">' + opts + '</select>' +
            '</div>' +
            '<div class="modal-actions">' +
            '<button class="btn"' + act('click', '_closeModal') + '>Cancel</button>' +
            '<button class="btn btn-primary"' + act('click', 'storeConfirmAssignBatch', [releaseId]) + '>Assign</button>' +
            '</div>';
        _showModal(html);
    });
}

async function storeConfirmAssignBatch(releaseId) {
    var sel = document.getElementById('batch-select');
    var batchId = sel ? (sel.value ? parseInt(sel.value, 10) : null) : null;
    _closeModal();
    var item = await dbGet('store_items', releaseId);
    if (!item) return;
    item.batch_id = batchId;
    await dbPut('store_items', item);
    renderStore();
}

// ---- Print ----

function storePrintAll() {
    Promise.all([dbGetAll('store_items'), dbGetAll('releases'), dbGetAll('store_batches')]).then(function (res) {
        _openPrintWindow(res[0], res[1], res[2], 'Full Inventory');
    });
}

function storePrintBatch(batchId, batchName) {
    Promise.all([dbGetAll('store_items'), dbGetAll('releases'), dbGetAll('store_batches')]).then(function (res) {
        var batchItems = res[0].filter(function (i) { return i.batch_id === batchId; });
        _openPrintWindow(batchItems, res[1], res[2], 'Batch: ' + batchName);
    });
}

function _openPrintWindow(storeItems, releases, batches, title) {
    var releaseMap = {};
    releases.forEach(function (r) { releaseMap[r.id] = r; });

    var rows = storeItems
        .map(function (item) {
            var rel = releaseMap[item.id] || {};
            return {
                serial: item.serial || '',
                artist: rel.artist || '',
                title: rel.title || '',
                year: rel.year || '',
                format: rel.format || '',
                media_condition: rel.media_condition || null,
                sleeve_condition: rel.sleeve_condition || null,
                median_price: item.median_price,
                median_price_currency: item.median_price_currency,
                guide_low: item.guide_low,
                guide_high: item.guide_high,
                guide_currency: item.guide_currency || null,
                guide_for_condition: item.guide_for_condition,
                store_status: item.store_status || 'active'
            };
        })
        .sort(function (a, b) { return a.serial.localeCompare(b.serial); });

    // Per currency: prices are in each seller's currency and are never converted.
    var totalLowest = formatCurrencyTotals(sumByCurrency(rows.map(function (r) {
        return r.median_price != null ? { amount: r.median_price, currency: r.median_price_currency || '' } : null;
    })));
    var today = new Date().toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });

    var tableRows = rows.map(function (r) {
        var price = r.median_price != null ? _formatPriceRange(r.median_price, null, r.median_price_currency) : '—';
        var guide = _storeGuideText(r) || '—';
        var sold = r.store_status === 'sold' ? ' [SOLD]' : '';
        return '<tr>' +
            '<td>' + esc(r.serial) + '</td>' +
            '<td>' + esc(r.artist) + '</td>' +
            '<td>' + esc(r.title) + '</td>' +
            '<td>' + esc(String(r.year || '')) + '</td>' +
            '<td>' + esc(r.format) + '</td>' +
            '<td>' + esc(_storeConditionText(r) || '—') + '</td>' +
            '<td>' + esc(price) + '</td>' +
            '<td>' + esc(guide) + '</td>' +
            '<td>' + esc(sold.trim()) + '</td>' +
            '</tr>';
    }).join('');

    function esc(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    var html = '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
        '<title>' + esc(title) + '</title>' +
        '<style>' +
        'body{font-family:monospace;font-size:12px;color:#000;padding:20px;}' +
        'h1{font-size:16px;margin-bottom:4px;}' +
        '.note{font-size:10px;color:#555;margin-top:6px;}' +
        '.sub{font-size:11px;color:#555;margin-bottom:16px;}' +
        'table{width:100%;border-collapse:collapse;}' +
        'th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #ccc;}' +
        'th{border-bottom:2px solid #000;font-weight:bold;}' +
        'tr:last-child td{border-bottom:none;}' +
        '.footer{margin-top:16px;border-top:2px solid #000;padding-top:8px;font-size:11px;}' +
        '@media print{body{padding:0;}}' +
        '</style></head><body>' +
        '<h1>' + esc(title) + '</h1>' +
        '<div class="sub">' + esc(today) + ' &nbsp;·&nbsp; ' + rows.length + ' records</div>' +
        '<table><thead><tr>' +
        '<th>Serial</th><th>Artist</th><th>Title</th><th>Year</th><th>Format</th><th>Condition</th><th>Lowest Listed</th><th>Price Range (guide)</th><th>Status</th>' +
        '</tr></thead><tbody>' + tableRows + '</tbody></table>' +
        '<div class="footer">Total records: ' + rows.length +
        (totalLowest ? ' &nbsp;·&nbsp; Total lowest value: ' + esc(totalLowest) : '') +
        '</div>' +
        '<div class="note">Condition: media / sleeve. Price range: Discogs suggested prices from Poor to Mint; ' +
        'in brackets, the suggestion for this copy\'s media grade.</div>' +
        '<script>window.onload=function(){window.print();};<\/script>' + // eslint-disable-line no-useless-escape -- keeps </script> from closing an inline script if this is ever inlined
        '</body></html>';

    var w = window.open('', '_blank');
    if (w) {
        w.document.write(html);
        w.document.close();
    }
}
