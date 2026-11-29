// Store serial numbers (src/store_serial.js): country names to codes, the
// serial prefix for a release's country string, the next free number, the
// duplicate check and the bulk serialization. A priority test target in
// docs/PROJECT_PLAN.md §5a.
//
// store_serial.js is a plain <script>; it is loaded into a VM context with an
// in-memory stand-in for the two IndexedDB calls it makes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'store_serial.js'), 'utf8');

function load(storeItems = []) {
    const db = { store_items: new Map(storeItems.map(i => [i.id, structuredClone(i)])), puts: [] };
    const ctx = {
        Date, JSON, Math, Object, Promise, console,
        dbGetAll: async name => {
            assert.equal(name, 'store_items');
            return [...db.store_items.values()].map(r => structuredClone(r));
        },
        dbPut: async (name, item) => {
            assert.equal(name, 'store_items');
            db.puts.push(item.id);
            db.store_items.set(item.id, structuredClone(item));
        },
    };
    vm.createContext(ctx);
    vm.runInContext(SRC, ctx, { filename: 'src/store_serial.js' });
    return { S: ctx, db };
}

const { S } = load();

// ---- countryToCode ----

test('countryToCode maps Discogs country names to two-letter codes', () => {
    assert.equal(S.countryToCode('Germany'), 'DE');
    assert.equal(S.countryToCode('Netherlands'), 'NL');
    assert.equal(S.countryToCode('Japan'), 'JP');
    assert.equal(S.countryToCode('Europe'), 'EU');
    assert.equal(S.countryToCode('Worldwide'), 'WW');
});

test('countryToCode folds the aliases Discogs uses onto one code', () => {
    for (const n of ['US', 'USA', 'United States']) assert.equal(S.countryToCode(n), 'US', n);
    // The project uses UK, not the ISO GB.
    for (const n of ['UK', 'United Kingdom', 'Great Britain']) assert.equal(S.countryToCode(n), 'UK', n);
    assert.equal(S.countryToCode('West Germany'), 'DE');
    assert.equal(S.countryToCode('East Germany'), 'DD');
    assert.equal(S.countryToCode('USSR'), 'SU');
    assert.equal(S.countryToCode('Soviet Union'), 'SU');
    assert.equal(S.countryToCode('Bosnia'), S.countryToCode('Bosnia and Herzegovina'));
    assert.equal(S.countryToCode('Korea'), S.countryToCode('South Korea'));
});

test('countryToCode ignores case and surrounding spaces', () => {
    assert.equal(S.countryToCode('  germany '), 'DE');
    assert.equal(S.countryToCode('UNITED KINGDOM'), 'UK');
    assert.equal(S.countryToCode('new zealand'), 'NZ');
});

test('countryToCode takes an unknown two-letter code as it is, upper-cased', () => {
    assert.equal(S.countryToCode('fr'), 'FR');
    assert.equal(S.countryToCode('QZ'), 'QZ');
    assert.equal(S.countryToCode(' be '), 'BE');
});

test('countryToCode gives XX for anything else', () => {
    for (const n of [undefined, null, '', '   ', 'Unknown', 'Atlantis', 'U.S.', 'ABC', 'D', '12']) {
        assert.equal(S.countryToCode(n), 'XX', String(n));
    }
});

test('every name in COUNTRY_CODES maps to a two-letter upper-case code', () => {
    for (const [name, code] of Object.entries(S.COUNTRY_CODES)) {
        assert.match(code, /^[A-Z]{2}$/, name);
        assert.equal(S.countryToCode(name), code, name);
    }
});

// ---- getSerialPrefix ----

test('getSerialPrefix: one country gives its code', () => {
    assert.equal(S.getSerialPrefix('Germany'), 'DE');
    assert.equal(S.getSerialPrefix(' Japan '), 'JP');
});

test('getSerialPrefix splits on "/" and ",", sorts the codes and joins two with "-"', () => {
    assert.equal(S.getSerialPrefix('UK/Europe'), 'EU-UK');
    assert.equal(S.getSerialPrefix('Europe / UK'), 'EU-UK', 'same prefix in either order');
    assert.equal(S.getSerialPrefix('USA, Canada'), 'CA-US');
    assert.equal(S.getSerialPrefix('Canada,USA'), 'CA-US');
    assert.equal(S.getSerialPrefix('Germany/Austria, Switzerland'), 'AT-CH', 'at most two, after sorting');
});

test('getSerialPrefix drops repeats and empty parts', () => {
    assert.equal(S.getSerialPrefix('USA/US'), 'US', 'two names for one country');
    assert.equal(S.getSerialPrefix('West Germany / Germany'), 'DE');
    assert.equal(S.getSerialPrefix('France,'), 'FR');
    assert.equal(S.getSerialPrefix('/Italy//'), 'IT');
});

test('getSerialPrefix gives XX with no country', () => {
    for (const c of [undefined, null, '', '   ', '/', ' , / ', 'Unknown']) {
        assert.equal(S.getSerialPrefix(c), 'XX', JSON.stringify(c));
    }
});

test('getSerialPrefix: "&" joins countries like "/" and ","', () => {
    // Decided 2026-11-06: Discogs writes joint releases as "UK & Europe".
    assert.equal(S.getSerialPrefix('UK & Europe'), 'EU-UK');
    assert.equal(S.getSerialPrefix('UK&Europe'), 'EU-UK');
    assert.equal(S.getSerialPrefix('&'), 'XX');
    // An unknown part still takes a slot in a joint prefix (unchanged).
    assert.equal(S.getSerialPrefix('Unknown / Germany'), 'DE-XX');
});

// ---- getNextSerial ----

test('getNextSerial starts at 001 and pads to three digits', () => {
    assert.equal(S.getNextSerial('DE', []), 'DE-001');
    assert.equal(S.getNextSerial('DE', [{ serial: 'DE-009' }]), 'DE-010');
    assert.equal(S.getNextSerial('EU-UK', [{ serial: 'EU-UK-041' }]), 'EU-UK-042');
});

test('getNextSerial follows the highest number and does not fill gaps', () => {
    const items = [{ serial: 'DE-001' }, { serial: 'DE-007' }, { serial: 'DE-003' }];
    assert.equal(S.getNextSerial('DE', items), 'DE-008');
});

test('getNextSerial counts only its own prefix', () => {
    const items = [
        { serial: 'US-050' },
        { serial: 'DE-NL-090' },   // a joint prefix starting with the same code
        { serial: 'DEX-070' },     // a longer prefix starting with the same letters
        { serial: 'DE-002' },
    ];
    assert.equal(S.getNextSerial('DE', items), 'DE-003');
    assert.equal(S.getNextSerial('DE-NL', items), 'DE-NL-091');
    assert.equal(S.getNextSerial('NL', items), 'NL-001');
});

test('getNextSerial matches serials in any case and keeps the prefix as given', () => {
    assert.equal(S.getNextSerial('DE', [{ serial: 'de-004' }]), 'DE-005');
    assert.equal(S.getNextSerial('de', [{ serial: 'DE-004' }]), 'de-005');
});

test('getNextSerial skips items with no serial or no number, and reads a manual suffix by its number', () => {
    const items = [{}, { serial: null }, { serial: '' }, { serial: 'DE-' }, { serial: 'DE-abc' }, { serial: 'DE-5b' }];
    assert.equal(S.getNextSerial('DE', items), 'DE-006');
});

test('getNextSerial goes past 999 without truncating', () => {
    assert.equal(S.getNextSerial('XX', [{ serial: 'XX-999' }]), 'XX-1000');
    assert.equal(S.getNextSerial('XX', [{ serial: 'XX-1000' }]), 'XX-1001');
});

// ---- isSerialTaken ----

test('isSerialTaken ignores case and surrounding spaces on both sides', () => {
    const items = [{ id: 1, serial: 'DE-001' }, { id: 2, serial: ' eu-uk-002 ' }];
    assert.equal(S.isSerialTaken('DE-001', items), true);
    assert.equal(S.isSerialTaken('de-001', items), true);
    assert.equal(S.isSerialTaken('  De-001  ', items), true);
    assert.equal(S.isSerialTaken('EU-UK-002', items), true);
    assert.equal(S.isSerialTaken('DE-002', items), false);
    assert.equal(S.isSerialTaken('DE-01', items), false, 'no loose number matching');
});

test('isSerialTaken leaves out the item being edited', () => {
    const items = [{ id: 10, serial: 'DE-001' }, { id: 11, serial: 'DE-002' }];
    assert.equal(S.isSerialTaken('DE-001', items, 10), false, 'keeping its own serial');
    assert.equal(S.isSerialTaken('DE-002', items, 10), true, 'taking another item\'s');
    // Ids are compared strictly; the store view passes the numeric release id.
    assert.equal(S.isSerialTaken('DE-001', items, '10'), true);
});

test('isSerialTaken is false for an empty list and skips items without a serial', () => {
    assert.equal(S.isSerialTaken('DE-001', []), false);
    assert.equal(S.isSerialTaken('DE-001', [{ id: 1 }, { id: 2, serial: null }]), false);
});

// ---- runSerialization ----

test('runSerialization numbers new releases in the order given, per prefix', async () => {
    const { S: app, db } = load();
    await app.runSerialization([
        { id: 1, country: 'Germany' },
        { id: 2, country: 'UK/Europe' },
        { id: 3, country: 'Germany' },
        { id: 4, country: '' },
        { id: 5, country: 'Europe, UK' },
    ]);
    const serial = id => db.store_items.get(id).serial;
    assert.deepEqual([1, 2, 3, 4, 5].map(serial), ['DE-001', 'EU-UK-001', 'DE-002', 'XX-001', 'EU-UK-002']);
    assert.deepEqual(db.puts, [1, 2, 3, 4, 5]);
});

test('runSerialization writes a complete new store item', async () => {
    const { S: app, db } = load();
    const before = Date.now();
    await app.runSerialization([{ id: 7, country: 'Japan' }]);
    const item = db.store_items.get(7);
    const { added_at, ...rest } = item;
    assert.deepEqual(rest, {
        id: 7, serial: 'JP-001', manual_serial: false, store_status: 'active',
        sold_date: null, sold_price: null, batch_id: null,
        median_price: null, median_price_currency: null, median_price_updated_at: null,
    });
    assert.ok(Date.parse(added_at) >= before - 1000, 'added_at is an ISO timestamp');
});

test('runSerialization continues after existing serials and leaves serialized releases alone', async () => {
    const existing = [
        { id: 1, serial: 'DE-004', manual_serial: false },
        { id: 2, serial: 'DE-010', manual_serial: true },
    ];
    const { S: app, db } = load(existing);
    await app.runSerialization([
        { id: 1, country: 'Germany' },   // already has a serial
        { id: 3, country: 'Germany' },
        { id: 3, country: 'Germany' },   // listed twice: serialized once
    ]);
    assert.equal(db.store_items.get(1).serial, 'DE-004');
    assert.equal(db.store_items.get(2).serial, 'DE-010');
    assert.equal(db.store_items.get(3).serial, 'DE-011');
    assert.deepEqual(db.puts, [3]);
});

test('runSerialization with nothing to do writes nothing', async () => {
    const { S: app, db } = load([{ id: 1, serial: 'US-001' }]);
    await app.runSerialization([]);
    await app.runSerialization([{ id: 1, country: 'USA' }]);
    assert.deepEqual(db.puts, []);
});

// ---- money: sale prices and per-currency totals ----

test('parseMoney reads the free text older versions saved', () => {
    assert.deepEqual({ ...S.parseMoney('USD 25.00') }, { amount: 25, currency: 'USD' });
    assert.deepEqual({ ...S.parseMoney('25,5 eur') }, { amount: 25.5, currency: 'EUR' });
    assert.deepEqual({ ...S.parseMoney('25') }, { amount: 25, currency: '' });
    assert.equal(S.parseMoney('about twenty'), null);
    assert.equal(S.parseMoney('USD 5 EUR'), null);
    assert.equal(S.parseMoney(''), null);
    assert.equal(S.parseMoney(null), null);
});

test('storeSoldMoney prefers the structured sale over the text', () => {
    assert.deepEqual({ ...S.storeSoldMoney({ sold_amount: 0, sold_currency: 'gbp', sold_price: 'USD 9' }) }, { amount: 0, currency: 'GBP' });
    assert.deepEqual({ ...S.storeSoldMoney({ sold_price: 'CAD 12.50' }) }, { amount: 12.5, currency: 'CAD' });
    assert.equal(S.storeSoldMoney({ sold_amount: null, sold_price: null }), null);
});

test('sumByCurrency never adds across currencies', () => {
    const totals = S.sumByCurrency([
        { amount: 10, currency: 'USD' }, { amount: 2.5, currency: 'EUR' }, null,
        { amount: 5, currency: 'USD' }, { amount: 1, currency: '' }, { amount: NaN, currency: 'USD' },
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(totals)), [
        { currency: 'EUR', amount: 2.5 }, { currency: 'USD', amount: 15 }, { currency: '', amount: 1 },
    ]);
    assert.equal(S.formatCurrencyTotals(totals), 'EUR 2.50 · USD 15.00 · 1.00');
    assert.equal(S.formatCurrencyTotals([]), '');
});

// ---- Condition and price-guide helpers ----

test('conditionShort keeps the grade code, passes other text through', () => {
    assert.equal(S.conditionShort('Very Good Plus (VG+)'), 'VG+');
    assert.equal(S.conditionShort('Near Mint (NM or M-)'), 'NM');
    assert.equal(S.conditionShort('Mint (M)'), 'M');
    assert.equal(S.conditionShort('Generic'), 'Generic');
    assert.equal(S.conditionShort(null), '');
});

test('collectionItemConditions reads media/sleeve from notes by field id', () => {
    const notes = [
        { field_id: 1, value: 'Very Good Plus (VG+)' },
        { field_id: 2, value: 'Generic' },
        { field_id: 3, value: 'shelf B' },
    ];
    assert.deepEqual({ ...S.collectionItemConditions(notes) }, { media: 'Very Good Plus (VG+)', sleeve: 'Generic' });
    // Custom ids from /collection/fields.
    assert.deepEqual({ ...S.collectionItemConditions(notes, { media: 3, sleeve: 9 }) }, { media: 'shelf B', sleeve: null });
    assert.deepEqual({ ...S.collectionItemConditions(undefined) }, { media: null, sleeve: null });
    assert.deepEqual({ ...S.collectionItemConditions([{ field_id: 1, value: '' }]) }, { media: null, sleeve: null });
});

test('conditionFieldIds finds the condition fields, defaults to 1/2', () => {
    assert.deepEqual({ ...S.conditionFieldIds(null) }, { media: 1, sleeve: 2 });
    assert.deepEqual({ ...S.conditionFieldIds({ fields: [
        { id: 7, name: 'Media Condition' }, { id: 8, name: 'Sleeve Condition' }, { id: 3, name: 'Notes' },
    ] }) }, { media: 7, sleeve: 8 });
});

test('priceSuggestionSummary gives low/high across grades and the one for a grade', () => {
    const data = {
        'Mint (M)': { currency: 'USD', value: 40 },
        'Very Good Plus (VG+)': { currency: 'USD', value: 18.5 },
        'Poor (P)': { currency: 'USD', value: 2 },
        'Fair (F)': { currency: 'USD', value: 0 },
    };
    assert.deepEqual({ ...S.priceSuggestionSummary(data, 'Very Good Plus (VG+)') },
        { low: 2, high: 40, currency: 'USD', for_condition: 18.5 });
    assert.equal(S.priceSuggestionSummary(data, null).for_condition, null);
    assert.equal(S.priceSuggestionSummary({}, null), null);
    assert.equal(S.priceSuggestionSummary(null, null), null);
});
