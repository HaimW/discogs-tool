var _marketplacePollInterval = null;
var _marketplaceSyncRunning = false;

// Background polls skip items checked within this window to avoid redundant calls.
var MARKETPLACE_STALE_MS = 20 * 60 * 1000;

// Price history (F10): a reading is kept when it differs from the last kept
// one, and at least once a day otherwise, so a sparkline has regular points
// without storing every 30-minute poll.
var PRICE_HISTORY_HEARTBEAT_MS = 24 * 60 * 60 * 1000;

function _priceReadingChanged(prev, numForSale, lowestPrice, currency) {
    return !prev ||
        (prev.num_for_sale || 0) !== numForSale ||
        (prev.lowest_price == null ? null : prev.lowest_price) !== lowestPrice ||
        (prev.currency || null) !== currency;
}

// Decides whether this reading goes into price_history. `existing` is the
// marketplace_stats row before this check (or undefined).
function _shouldSnapshot(existing, numForSale, lowestPrice, currency, nowMs) {
    if (!existing || !existing.snapshot_at) return true;
    if (_priceReadingChanged(existing, numForSale, lowestPrice, currency)) return true;
    var lastMs = dateMs(existing.snapshot_at);
    return lastMs === null || nowMs - lastMs >= PRICE_HISTORY_HEARTBEAT_MS;
}

// Max-price alerts (F9). Given the marketplace_stats row before this check
// (or undefined), this reading {num_for_sale, lowest_price, currency} and the
// want's want_alerts row (or undefined), decides which alerts to raise and the
// new `under_max` guard for the stats row:
//   - No usable baseline (no row, or one restored from a backup, M5): no
//     alert; the guard is set silently from this reading.
//   - A max applies only when its currency matches the reading's. Otherwise
//     (none set, or a mismatch) the plain 0 -> 1+ for-sale alert is used.
//   - 'under_max' fires on entering (for sale && lowest <= max), and not again
//     until the reading leaves that state (price above max, or none for sale).
//   - The plain 0 -> 1+ alert is suppressed when the lowest price is above an
//     applicable max, and is superseded by an 'under_max' alert raised at once.
// Returns { notify: ['for_sale' | 'under_max'], under_max, max_applies }.
function _wantAlertDecision(prev, reading, wantAlert) {
    var num = reading.num_for_sale || 0;
    var lowest = reading.lowest_price == null ? null : Number(reading.lowest_price);
    var max = wantAlert ? Number(wantAlert.max_price) : NaN;
    var maxApplies = !!(wantAlert && max > 0 && reading.currency &&
        wantAlert.currency === reading.currency);
    var underNow = maxApplies && num > 0 && lowest !== null && lowest <= max;
    var result = { notify: [], under_max: underNow, max_applies: maxApplies };

    if (!prev || prev.baseline_restored) return result;

    if (underNow && !prev.under_max) {
        result.notify.push('under_max');
    } else if (num > 0 && (prev.num_for_sale || 0) === 0) {
        var aboveMax = maxApplies && lowest !== null && lowest > max;
        if (!aboveMax) result.notify.push('for_sale');
    }
    return result;
}

// Everything kept about a want, removed with it: its marketplace reading, its
// alerts, its price history (M2) and its max price (F9). Safe to call for an
// id with none of these.
async function removeWantData(releaseId) {
    await dbDelete('marketplace_stats', releaseId);
    await dbDelete('want_alerts', releaseId);
    var removedAlerts = await dbDeleteByIndex('notifications', 'release_id', releaseId);
    await dbDeleteByIndex('price_history', 'release_id', releaseId);
    if (removedAlerts) updateNotifBadge();
}

async function syncMarketplaceStats(silent, config) {
    if (_marketplaceSyncRunning) return;
    _marketplaceSyncRunning = true;
    try {
        if (!config) config = await getConfig();
        if (!config.token || !config.username) return;

        var wants = await dbGetAll('wants');
        if (wants.length === 0) return;

        // Silent (background) mode: skip items checked recently.
        var toCheck = wants;
        if (silent) {
            var cutoff = Date.now() - MARKETPLACE_STALE_MS;
            var statsMap = {};
            var allStats = await dbGetAll('marketplace_stats');
            allStats.forEach(function (s) { statsMap[s.id] = s; });
            toCheck = wants.filter(function (w) {
                var s = statsMap[w.id];
                var checkedMs = s ? dateMs(s.checked_at) : null;
                return checkedMs === null || checkedMs < cutoff;
            });
            if (toCheck.length === 0) return;
        }

        if (!silent) showSyncBanner('Checking marketplace availability (0/' + toCheck.length + ')...');

        for (var i = 0; i < toCheck.length; i++) {
            var w = toCheck[i];
            if (!silent) showSyncBanner('Checking availability: ' + (i + 1) + '/' + toCheck.length + ' — ' + w.artist);
            try {
                // Authenticated /marketplace/stats: returns num_for_sale and
                // lowest_price as { value, currency }, and its authorization
                // preflight is accepted (checked 2026-10-13). /releases/{id} is
                // no substitute — its lowest_price is a bare number, no currency.
                var data = await discogsGet('/marketplace/stats/' + w.id, config);
                var numForSale = (data && data.num_for_sale) || 0;
                var lowestPrice = (data && data.lowest_price) ? data.lowest_price.value : null;
                var currency = (data && data.lowest_price) ? data.lowest_price.currency : null;

                var existing = await dbGet('marketplace_stats', w.id);
                var wantAlert = await dbGet('want_alerts', w.id);
                // A row restored from a backup carries an old count, not one
                // this browser saw: it is no baseline (M5). Alerts need a
                // change this browser saw; see _wantAlertDecision.
                var decision = _wantAlertDecision(existing,
                    { num_for_sale: numForSale, lowest_price: lowestPrice, currency: currency }, wantAlert);
                for (var ni = 0; ni < decision.notify.length; ni++) {
                    var note = {
                        type: decision.notify[ni],
                        release_id: w.id,
                        artist: w.artist,
                        title: w.title,
                        num_for_sale: numForSale,
                        lowest_price: lowestPrice,
                        currency: currency,
                        seen: false,
                        created_at: new Date().toISOString()
                    };
                    if (note.type === 'under_max') {
                        note.max_price = Number(wantAlert.max_price);
                        note.max_currency = wantAlert.currency;
                    }
                    await dbPut('notifications', note);
                }
                if (decision.notify.length) updateNotifBadge();

                var nowMs = Date.now();
                var checkedAt = new Date(nowMs).toISOString();
                var snapshotAt = existing ? (existing.snapshot_at || null) : null;
                if (_shouldSnapshot(existing, numForSale, lowestPrice, currency, nowMs)) {
                    await dbPut('price_history', {
                        id: w.id + '_' + checkedAt,
                        release_id: w.id,
                        checked_at: checkedAt,
                        num_for_sale: numForSale,
                        lowest_price: lowestPrice,
                        currency: currency
                    });
                    snapshotAt = checkedAt;
                }

                await dbPut('marketplace_stats', {
                    id: w.id,
                    num_for_sale: numForSale,
                    lowest_price: lowestPrice,
                    currency: currency,
                    checked_at: checkedAt,
                    snapshot_at: snapshotAt,
                    under_max: decision.under_max
                });
            } catch (err) {
                console.error('Marketplace stats error for ' + w.id + ':', err);
            }
        }

        if (_currentView === 'wantlist') renderWantList();
        if (!silent) {
            hideSyncBanner();
            showToast('Availability check complete', 'success');
        }
    } finally {
        _marketplaceSyncRunning = false;
    }
}

function stopMarketplacePoll() {
    clearInterval(_marketplacePollInterval);
    _marketplacePollInterval = null;
}

function startMarketplacePoll() {
    if (_marketplacePollInterval) return;
    _marketplacePollInterval = setInterval(function () {
        getConfig().then(function (config) {
            // _syncRunning: the collection sync or the stats backfill is using the API.
            if (config.token && config.username && !_marketplaceSyncRunning && !_wantSyncRunning && !_syncRunning) {
                syncMarketplaceStats(true, config);
            }
        });
    }, 30 * 60 * 1000);
}

function updateNotifBadge() {
    return dbGetAll('notifications').then(function (all) {
        var unseen = all.filter(function (n) { return !n.seen; }).length;
        var badge = document.getElementById('notif-badge');
        if (!badge) return;
        badge.textContent = unseen;
        badge.style.display = unseen > 0 ? 'inline-flex' : 'none';
    });
}

function toggleNotifPanel() {
    var panel = document.getElementById('notif-panel');
    if (!panel) return;
    if (panel.classList.contains('open')) {
        closeNotifPanel();
    } else {
        openNotifPanel();
    }
}

function openNotifPanel() {
    dbGetAll('notifications').then(function (notifications) {
        var markPromises = notifications.filter(function (n) { return !n.seen; }).map(function (n) {
            n.seen = true;
            return dbPut('notifications', n);
        });
        Promise.all(markPromises).then(function () { updateNotifBadge(); });

        // Undated alerts sort last instead of scrambling the order (L5).
        notifications.sort(function (a, b) { return (dateMs(b.created_at) || 0) - (dateMs(a.created_at) || 0); });

        var html = '<div class="notif-header">';
        html += '<span class="notif-title">Marketplace Alerts</span>';
        html += '<div class="notif-header-actions">';
        if (notifications.length > 0) {
            html += '<button class="btn btn-sm btn-danger"' + act('click', 'clearAllNotifications') + '>Clear all</button>';
        }
        html += '<button class="btn btn-sm"' + act('click', 'closeNotifPanel') + '>&times;</button>';
        html += '</div></div>';

        html += '<div class="notif-list">';
        if (notifications.length === 0) {
            html += '<div class="notif-empty">No alerts yet.<br>You\'ll be notified when records on your want list go on sale, ' +
                'or drop to a max price you set on a want (&#128276;).' +
                '<br><button class="btn btn-sm"' + act('click', 'notifOpenWantList') + '>Open want list</button></div>';
        } else {
            notifications.forEach(function (n) {
                html += '<div class="notif-item">';
                html += '<div class="notif-item-info">';
                html += '<div class="notif-item-artist">' + escHtml(n.artist) + '</div>';
                html += '<div class="notif-item-title">' + escHtml(n.title) + '</div>';
                html += '<div class="notif-item-detail">';
                html += '<span class="notif-count">' + n.num_for_sale + ' for sale';
                if (n.lowest_price) html += ' · ' + escHtml(n.currency || '') + ' ' + Number(n.lowest_price).toFixed(2);
                if (n.type === 'under_max' && n.max_price != null) {
                    html += ' · at or under your max ' + escHtml(n.max_currency || '') + ' ' + Number(n.max_price).toFixed(2);
                }
                html += '</span>';
                html += '<span class="notif-time">' + formatTimeAgo(n.created_at) + '</span>';
                html += '</div></div>';
                html += '<a class="btn btn-sm btn-primary" href="https://www.discogs.com/sell/release/' + n.release_id + '" target="_blank" rel="noopener"' + act('click', 'closeNotifPanel') + '>Buy &#128722;</a>';
                html += '</div>';
            });
        }
        html += '</div>';

        var panel = document.getElementById('notif-panel');
        panel.innerHTML = html;
        panel.classList.add('open');
    });
}

function notifOpenWantList() {
    closeNotifPanel();
    navigate('wantlist');
}

function closeNotifPanel() {
    var panel = document.getElementById('notif-panel');
    if (panel) panel.classList.remove('open');
}

function clearAllNotifications() {
    dbClear('notifications').then(function () {
        updateNotifBadge();
        openNotifPanel();
    });
}

// '' for a missing or malformed date (L5), rather than "NaNd ago". A time a
// little ahead of this clock (another device's) reads as "just now".
function formatTimeAgo(iso) {
    var ms = dateMs(iso);
    if (ms === null) return '';
    var diff = Date.now() - ms;
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    return Math.floor(hrs / 24) + 'd ago';
}

function exportWantListCSV() {
    dbGetAll('wants').then(function (wants) {
        var lines = ['Artist,Title,Year,Formats,Genres,Styles,Labels,Notes,Rating,Date Added'];
        wants.forEach(function (w) {
            lines.push([
                _csvCell(w.artist), _csvCell(w.title), _csvCell(w.year || ''),
                _csvCell(w.formats || ''), _csvCell(w.genres || ''), _csvCell(w.styles || ''),
                _csvCell(w.labels || ''), _csvCell(w.notes || ''),
                _csvCell(w.rating || ''), _csvCell(w.date_added || '')
            ].join(','));
        });
        downloadBlob('want-list.csv', 'text/csv', lines.join('\n') + '\n');
    });
}

function wlDigDeeper() {
    var panel = document.getElementById('wl-dig-deeper-panel');
    if (!panel) return;
    if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
    panel.innerHTML = '<div class="wl-price-loading">Analysing…</div>';
    panel.style.display = 'block';

    Promise.all([dbGetAll('wants'), dbGetAll('releases')]).then(function (results) {
        var wants = results[0];
        var collection = results[1];

        var collGenres = {};
        var collStyles = {};
        var collArtists = {};
        collection.forEach(function (r) {
            if (r.genres) r.genres.split(', ').forEach(function (g) { if (g) collGenres[g] = true; });
            if (r.styles) r.styles.split(', ').forEach(function (s) { if (s) collStyles[s] = true; });
            if (r.artist) r.artist.split(', ').forEach(function (a) { a = a.trim(); if (a) collArtists[a] = true; });
        });

        var newGenreCounts = {};
        var newStyleCounts = {};
        var newArtistCounts = {};
        wants.forEach(function (w) {
            if (w.genres) w.genres.split(', ').forEach(function (g) {
                if (g && !collGenres[g]) newGenreCounts[g] = (newGenreCounts[g] || 0) + 1;
            });
            if (w.styles) w.styles.split(', ').forEach(function (s) {
                if (s && !collStyles[s]) newStyleCounts[s] = (newStyleCounts[s] || 0) + 1;
            });
            if (w.artist) w.artist.split(', ').forEach(function (a) {
                a = a.trim();
                if (a && !collArtists[a]) newArtistCounts[a] = (newArtistCounts[a] || 0) + 1;
            });
        });

        var topNewGenres  = Object.keys(newGenreCounts).sort(function (a, b) { return newGenreCounts[b]  - newGenreCounts[a];  }).slice(0, 10);
        var topNewStyles  = Object.keys(newStyleCounts).sort(function (a, b) { return newStyleCounts[b]  - newStyleCounts[a];  }).slice(0, 10);
        var topNewArtists = Object.keys(newArtistCounts).sort(function (a, b) { return newArtistCounts[b] - newArtistCounts[a]; }).slice(0, 10);

        var html = '<div class="wl-dig-deeper">';
        html += '<div class="wl-dd-header"><h3>🔍 Dig Deeper — Gaps in Your Collection</h3>';
        html += '<button class="btn btn-clear"' + act('click', 'wlCloseDigDeeper') + '>Close</button></div>';
        html += '<p class="wl-dd-subtitle">Genres, styles, and artists from your want list not yet represented in your collection:</p>';

        if (topNewGenres.length > 0) {
            html += '<div class="wl-dd-section"><h4>New Genres</h4><div class="genre-pills">';
            topNewGenres.forEach(function (g) {
                html += '<span class="genre-pill"' + act('click', 'wlSetFilter', ['genre', g]) + '>' +
                    escHtml(g) + ' <span class="pill-count">' + newGenreCounts[g] + '</span></span>';
            });
            html += '</div></div>';
        }

        if (topNewStyles.length > 0) {
            html += '<div class="wl-dd-section"><h4>New Styles</h4><div class="genre-pills">';
            topNewStyles.forEach(function (s) {
                html += '<span class="genre-pill">' + escHtml(s) + ' <span class="pill-count">' + newStyleCounts[s] + '</span></span>';
            });
            html += '</div></div>';
        }

        if (topNewArtists.length > 0) {
            html += '<div class="wl-dd-section"><h4>New Artists</h4><div class="genre-pills">';
            topNewArtists.forEach(function (a) {
                html += '<span class="genre-pill">' + escHtml(a) + '</span>';
            });
            html += '</div></div>';
        }

        if (!topNewGenres.length && !topNewStyles.length && !topNewArtists.length) {
            html += '<p class="empty-subtitle" style="padding:16px 0;">All genres and artists in your want list are already in your collection!</p>';
        }

        html += '</div>';
        panel.innerHTML = html;
    });
}


function wlCloseDigDeeper() {
    var panel = document.getElementById('wl-dig-deeper-panel');
    if (panel) panel.style.display = 'none';
}

// ============ Price suggestions by condition (Store and Want List) ============
//
// GET /marketplace/price_suggestions/{id} needs the account's own token, and
// Discogs answers it only for accounts that have filled in their seller
// settings; prices come in that account's selling currency. Anyone else gets
// an error, which is explained here rather than shown as a bare failure.

var PRICE_GUIDE_CONDITIONS = [
    'Mint (M)', 'Near Mint (NM or M-)', 'Very Good Plus (VG+)',
    'Very Good (VG)', 'Good Plus (G+)', 'Good (G)', 'Fair (F)', 'Poor (P)'
];
var SELLER_SETTINGS_URL = 'https://www.discogs.com/settings/seller';

function priceGuideHtml(data, title) {
    var html = '<div class="wl-price-table">';
    html += '<div class="wl-price-header">' + escHtml(title) + '</div>';
    var hasData = false;
    PRICE_GUIDE_CONDITIONS.forEach(function (cond) {
        var entry = data && data[cond];
        if (!entry || !entry.value) return;
        hasData = true;
        html += '<div class="wl-price-row">';
        html += '<span class="wl-price-cond">' + escHtml(cond.split('(')[0].trim()) + '</span>';
        html += '<span class="wl-price-val">' + escHtml(entry.currency || '') + ' ' + Number(entry.value).toFixed(2) + '</span>';
        html += '</div>';
    });
    if (!hasData) html += '<div class="wl-price-empty">Discogs has no price suggestions for this release.</div>';
    return html + '</div>';
}

// Why the request failed, in words the person can act on.
function priceGuideErrorHtml(err) {
    var status = err && err.status;
    var msg = (err && err.discogsMessage) || '';
    var seller = /seller/i.test(msg);
    var text;
    if (status === 401) {
        text = 'Discogs did not accept your token. Check it on the Setup page.';
    } else if (seller || status === 403 || status === 422) {
        text = 'Discogs only gives price suggestions to accounts with seller settings filled in. ' +
            '<a href="' + SELLER_SETTINGS_URL + '" target="_blank" rel="noopener">Fill in your seller settings on Discogs</a>, then try again.';
        return '<div class="wl-price-empty">' + text +
            (msg && !seller ? ' <span class="text-dim">(' + escHtml(msg) + ')</span>' : '') + '</div>';
    } else if (status === 404) {
        text = 'Discogs does not know this release.';
    } else if (status) {
        text = 'Discogs refused the request (HTTP ' + status + ')' + (msg ? ': ' + msg : '') + '.';
    } else {
        text = 'Could not reach Discogs. Check your connection and try again.';
    }
    return '<div class="wl-price-empty">' + escHtml(text) + '</div>';
}

// Fills `panel` with the price guide for `releaseId`.
function loadPriceGuide(panel, releaseId, title) {
    return getConfig()
        .then(function (config) { return discogsGet('/marketplace/price_suggestions/' + releaseId, config); })
        .then(function (data) { panel.innerHTML = priceGuideHtml(data, title); })
        .catch(function (err) {
            console.warn('Price guide for release ' + releaseId + ' failed:', err);
            panel.innerHTML = priceGuideErrorHtml(err);
        });
}
