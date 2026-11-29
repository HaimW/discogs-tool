// ============ Store — Country Codes & Serial Utilities ============

var COUNTRY_CODES = {
    'Afghanistan': 'AF', 'Albania': 'AL', 'Algeria': 'DZ', 'Andorra': 'AD',
    'Angola': 'AO', 'Argentina': 'AR', 'Armenia': 'AM', 'Australia': 'AU',
    'Austria': 'AT', 'Azerbaijan': 'AZ', 'Belgium': 'BE', 'Bolivia': 'BO',
    'Bosnia': 'BA', 'Bosnia and Herzegovina': 'BA', 'Brazil': 'BR',
    'Bulgaria': 'BG', 'Canada': 'CA', 'Chile': 'CL', 'China': 'CN',
    'Colombia': 'CO', 'Costa Rica': 'CR', 'Croatia': 'HR', 'Cuba': 'CU',
    'Cyprus': 'CY', 'Czech Republic': 'CZ', 'Czechoslovakia': 'CS',
    'Denmark': 'DK', 'Ecuador': 'EC', 'Egypt': 'EG', 'Estonia': 'EE',
    'Europe': 'EU', 'Finland': 'FI', 'France': 'FR', 'Germany': 'DE',
    'East Germany': 'DD', 'West Germany': 'DE', 'Ghana': 'GH',
    'Greece': 'GR', 'Guatemala': 'GT', 'Hong Kong': 'HK', 'Hungary': 'HU',
    'Iceland': 'IS', 'India': 'IN', 'Indonesia': 'ID', 'Iran': 'IR',
    'Iraq': 'IQ', 'Ireland': 'IE', 'Israel': 'IL', 'Italy': 'IT',
    'Jamaica': 'JM', 'Japan': 'JP', 'Jordan': 'JO', 'Kenya': 'KE',
    'Latvia': 'LV', 'Lebanon': 'LB', 'Lithuania': 'LT', 'Luxembourg': 'LU',
    'Malaysia': 'MY', 'Malta': 'MT', 'Mexico': 'MX', 'Morocco': 'MA',
    'Netherlands': 'NL', 'New Zealand': 'NZ', 'Nigeria': 'NG', 'Norway': 'NO',
    'Pakistan': 'PK', 'Panama': 'PA', 'Peru': 'PE', 'Philippines': 'PH',
    'Poland': 'PL', 'Portugal': 'PT', 'Romania': 'RO', 'Russia': 'RU',
    'Saudi Arabia': 'SA', 'Serbia': 'RS', 'Singapore': 'SG', 'Slovakia': 'SK',
    'Slovenia': 'SI', 'South Africa': 'ZA', 'South Korea': 'KR',
    'Korea': 'KR', 'Spain': 'ES', 'Sri Lanka': 'LK', 'Sweden': 'SE',
    'Switzerland': 'CH', 'Taiwan': 'TW', 'Thailand': 'TH', 'Tunisia': 'TN',
    'Turkey': 'TR', 'Ukraine': 'UA', 'UK': 'UK', 'United Kingdom': 'UK',
    'Great Britain': 'UK', 'Uruguay': 'UY', 'US': 'US', 'USA': 'US',
    'United States': 'US', 'USSR': 'SU', 'Soviet Union': 'SU',
    'Venezuela': 'VE', 'Vietnam': 'VN', 'Worldwide': 'WW',
    'Yugoslavia': 'YU', 'Zimbabwe': 'ZW'
};

function countryToCode(name) {
    if (!name) return 'XX';
    var trimmed = name.trim();
    if (!trimmed) return 'XX';
    if (COUNTRY_CODES[trimmed]) return COUNTRY_CODES[trimmed];
    var upper = trimmed.toUpperCase();
    for (var k in COUNTRY_CODES) {
        if (k.toUpperCase() === upper) return COUNTRY_CODES[k];
    }
    if (/^[A-Z]{2}$/i.test(trimmed)) return trimmed.toUpperCase();
    return 'XX';
}

function getSerialPrefix(countryStr) {
    if (!countryStr || !countryStr.trim()) return 'XX';
    // Discogs writes joint releases as "UK & Europe" as well as "UK/Europe".
    var parts = countryStr.split(/[/,&]/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return 'XX';
    var codes = parts.map(countryToCode);
    codes = codes.filter(function (c, i, arr) { return arr.indexOf(c) === i; });
    codes.sort();
    return codes.slice(0, 2).join('-');
}

function getNextSerial(prefix, existingItems) {
    var prefixUpper = prefix.toUpperCase() + '-';
    var max = 0;
    existingItems.forEach(function (item) {
        if (!item.serial) return;
        var s = item.serial.toUpperCase();
        if (s.indexOf(prefixUpper) === 0) {
            var num = parseInt(s.slice(prefixUpper.length), 10);
            if (!isNaN(num) && num > max) max = num;
        }
    });
    return prefix + '-' + String(max + 1).padStart(3, '0');
}

function isSerialTaken(serial, existingItems, excludeId) {
    var norm = serial.toUpperCase().trim();
    return existingItems.some(function (item) {
        if (item.id === excludeId) return false;
        return (item.serial || '').toUpperCase().trim() === norm;
    });
}

async function runSerialization(releasesToSerialize) {
    var existingItems = await dbGetAll('store_items');

    for (var i = 0; i < releasesToSerialize.length; i++) {
        var rel = releasesToSerialize[i];
        var alreadyIn = existingItems.some(function (s) { return s.id === rel.id; });
        if (alreadyIn) continue;

        var prefix = getSerialPrefix(rel.country);
        var serial = getNextSerial(prefix, existingItems);
        var newItem = {
            id: rel.id,
            serial: serial,
            manual_serial: false,
            store_status: 'active',
            sold_date: null,
            sold_price: null,
            batch_id: null,
            median_price: null,
            median_price_currency: null,
            median_price_updated_at: null,
            added_at: new Date().toISOString()
        };
        await dbPut('store_items', newItem);
        existingItems.push(newItem);
    }
}

// ---- Money: sale prices and totals per currency ----

// A store item's sale as { amount, currency }, or null when it has none or it
// cannot be read. Sales saved by older versions hold only free text in
// sold_price ("USD 25.00", "25 EUR", "25"); that text is parsed here.
function storeSoldMoney(item) {
    if (!item) return null;
    if (typeof item.sold_amount === 'number' && isFinite(item.sold_amount)) {
        return { amount: item.sold_amount, currency: (item.sold_currency || '').toUpperCase() };
    }
    return parseMoney(item.sold_price);
}

function parseMoney(text) {
    if (text == null) return null;
    var s = String(text).trim();
    if (!s) return null;
    var m = s.match(/^([A-Za-z]{3})?\s*([0-9]+(?:[.,][0-9]{1,2})?)\s*([A-Za-z]{3})?$/);
    if (!m || (m[1] && m[3])) return null;
    return { amount: parseFloat(m[2].replace(',', '.')), currency: (m[1] || m[3] || '').toUpperCase() };
}

// Adds up { amount, currency } entries per currency, never across them.
// Returns [{ currency, amount }] sorted by currency ('' = none stated, last).
function sumByCurrency(entries) {
    var totals = {};
    entries.forEach(function (e) {
        if (!e || typeof e.amount !== 'number' || !isFinite(e.amount)) return;
        var c = e.currency || '';
        totals[c] = (totals[c] || 0) + e.amount;
    });
    return Object.keys(totals)
        .sort(function (a, b) { return (a === '') - (b === '') || a.localeCompare(b); })
        .map(function (c) { return { currency: c, amount: totals[c] }; });
}

// "USD 30.00 · EUR 12.50", or '' for no totals.
function formatCurrencyTotals(totals) {
    return totals.map(function (t) {
        return ((t.currency ? t.currency + ' ' : '') + t.amount.toFixed(2)).trim();
    }).join(' · ');
}

// ---- Condition and price-guide helpers ----

// Discogs grading scale, best first. Collection dropdowns and
// /marketplace/price_suggestions both use these exact strings.
var DISCOGS_CONDITIONS = [
    'Mint (M)', 'Near Mint (NM or M-)', 'Very Good Plus (VG+)', 'Very Good (VG)',
    'Good Plus (G+)', 'Good (G)', 'Fair (F)', 'Poor (P)'
];

// "Very Good Plus (VG+)" -> "VG+"; other text (sleeve "Generic", "No Cover",
// free text) is returned trimmed.
function conditionShort(text) {
    if (!text) return '';
    var m = String(text).match(/\(([^)]+)\)\s*$/);
    if (!m) return String(text).trim();
    return m[1].replace(/^NM or M-$/, 'NM');
}

// Media and sleeve condition of a collection item, from its `notes`
// ([{ field_id, value }]). `fieldIds` = { media, sleeve } from the user's
// /collection/fields; Discogs' defaults are 1 and 2.
function collectionItemConditions(notes, fieldIds) {
    var ids = fieldIds || { media: 1, sleeve: 2 };
    var out = { media: null, sleeve: null };
    (notes || []).forEach(function (n) {
        if (!n || n.value == null || n.value === '') return;
        if (n.field_id === ids.media) out.media = String(n.value);
        else if (n.field_id === ids.sleeve) out.sleeve = String(n.value);
    });
    return out;
}

// Field ids of "Media Condition" / "Sleeve Condition" in a
// /users/{u}/collection/fields response, defaulting to 1 / 2.
function conditionFieldIds(fieldsResponse) {
    var ids = { media: 1, sleeve: 2 };
    ((fieldsResponse && fieldsResponse.fields) || []).forEach(function (f) {
        var name = String(f.name || '').toLowerCase();
        if (name === 'media condition') ids.media = f.id;
        else if (name === 'sleeve condition') ids.sleeve = f.id;
    });
    return ids;
}

// From a /marketplace/price_suggestions response: the lowest and highest
// suggestion across conditions, and the one for `condition` (if given).
// Returns null when the response holds no usable prices.
function priceSuggestionSummary(data, condition) {
    if (!data) return null;
    var low = null, high = null, currency = null, forCond = null;
    DISCOGS_CONDITIONS.forEach(function (c) {
        var e = data[c];
        var v = e ? Number(e.value) : NaN;
        if (!isFinite(v) || v <= 0) return;
        if (low === null || v < low) low = v;
        if (high === null || v > high) high = v;
        currency = currency || e.currency || null;
        if (c === condition) forCond = v;
    });
    if (low === null) return null;
    return { low: low, high: high, currency: currency, for_condition: forCond };
}
