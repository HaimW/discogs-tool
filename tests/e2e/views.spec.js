// Click-through smoke test of every screen with seeded data and no network
// (originally the hand-run P4 handler-migration check). Fails on any page
// error or console.error (see fixtures.js).
const { test, expect, seedApp, navTo } = require('./fixtures');

test.beforeEach(async ({ page }) => {
    await seedApp(page);
});

test('every top-nav view renders, with no inline event handlers', async ({ page }) => {
    // Taken from the DOM so a newly added view is covered automatically.
    const views = await page.locator('.nav-link[data-nav]').evaluateAll((els) => els.map((e) => e.dataset.nav));
    expect(views).toEqual(expect.arrayContaining(['collection', 'tracks', 'wantlist', 'setlists', 'store', 'backup']));
    for (const view of views) {
        await test.step(view, async () => {
            await navTo(page, view);
            await expect(page.locator('#app')).not.toBeEmpty();
            const inline = await page.evaluate(() => document.querySelectorAll('[onclick],[onchange],[oninput],[onkeydown]').length);
            expect(inline, view + ': elements still carrying inline handlers').toBe(0);
        });
    }
});

test('collection: filter, sort, pager, search, release page, add to setlist', async ({ page }) => {
    await page.locator('.genre-pill[data-on-click="setFilter"]', { hasText: 'House' }).first().click();
    await expect(page.locator('.genre-pill.active', { hasText: 'House' })).toHaveCount(1);
    await page.locator('.genre-pill', { hasText: /^All$/ }).first().click();
    await expect(page.locator('.genre-pill.active').first()).toHaveText('All');

    await page.locator('.sort-option').nth(1).click();
    await expect(page.locator('.sort-option').nth(1)).toHaveClass(/\bactive\b/);

    await page.locator('.page-link', { hasText: /^2$/ }).first().click();
    await expect(page.locator('.page-link.active')).toHaveText(['2']);

    await page.fill('#search-input', '7');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('.btn-clear')).toBeVisible();
    await expect(page.locator('.release-card').first()).toBeVisible();
    await page.locator('.btn-clear').click();
    await expect(page.locator('.btn-clear')).toHaveCount(0);

    await page.locator('.release-card').first().click();
    await expect(page.locator('.back-link')).toBeVisible();

    await page.locator('.meta-btn[data-on-click="toggleTrackMetaEditor"]').first().click();
    const wheelSeg = page.locator('.camelot-seg').nth(3);
    await wheelSeg.click();
    await page.locator('button[data-on-click="toggleTrackMetaEditor"]').first().click();
    await expect(wheelSeg, 'meta editor closes on cancel').toBeHidden();

    await page.locator('.add-btn').first().click();
    await page.locator('.popover-item[data-id]').first().click();
    await expect(page.locator('.popover-item[data-id]')).toHaveCount(0);

    await page.locator('.back-link').click();
    await expect(page.locator('.release-card').first()).toBeVisible();
});

test('tracks: rating and key filters, reset, artist opens release', async ({ page }) => {
    await navTo(page, 'tracks');
    await page.locator('.rating-pill').nth(1).click();
    await expect(page.locator('.rating-pill').nth(1)).toHaveClass(/\bactive\b/);
    await page.selectOption('select[data-on-change="tSetFilter"]', { index: 1 });
    await expect(page.locator('.btn-clear[data-on-click="tClearFilters"]')).toBeVisible();
    await page.locator('.btn-clear[data-on-click="tClearFilters"]').click();
    await expect(page.locator('select[data-on-change="tSetFilter"]').first()).toHaveJSProperty('selectedIndex', 0);
    await page.locator('.t-artist').first().click();
    await expect(page.locator('.back-link')).toBeVisible();
});

test('want list: pager, price panel, dig deeper', async ({ page }) => {
    await navTo(page, 'wantlist');
    await page.locator('.page-link', { hasText: /^2$/ }).first().click();
    await expect(page.locator('.page-link.active')).toHaveText(['2']);
    await page.locator('button[data-on-click="wlOpenPricePanel"]').first().click();
    await page.locator('.wl-dd-btn').first().click();
    await expect(page.locator('#wl-dig-deeper-panel')).toBeVisible();
    await page.locator('button[data-on-click="wlCloseDigDeeper"]').first().click();
    await expect(page.locator('#wl-dig-deeper-panel'), 'dig deeper closes').toBeHidden();
});

test('setlists: open, rename saves on change, export menu', async ({ page }) => {
    await navTo(page, 'setlists');
    await page.locator('.setlist-card').first().click();
    const name = page.locator('.setlist-name-input');
    await name.fill('Friday renamed');
    await name.press('Tab');
    await expect.poll(
        () => page.evaluate(async () => (await dbGetAll('setlists')).map((s) => s.name)),
        { message: 'setlist rename (change action) saves' },
    ).toContain('Friday renamed');

    const menu = page.locator('button[data-on-click="toggleExportMenu"]').first();
    await menu.click();
    await expect(page.locator('.popover-item', { hasText: 'M3U playlist' })).toBeVisible();
    await menu.click();
    await expect(page.locator('.popover-item', { hasText: 'M3U playlist' })).toBeHidden();
});

test('store: status filter, search, new batch via Enter', async ({ page }) => {
    await navTo(page, 'store');
    await page.locator('.genre-pill', { hasText: 'Active' }).first().click();
    await expect(page.locator('.genre-pill.active', { hasText: 'Active' })).toHaveCount(1);
    await page.fill('#store-search-input', 'A-0');
    await page.locator('button[data-on-click="storeNewBatchPrompt"]').click();
    await page.fill('#new-batch-name', 'Smoke batch');
    await page.press('#new-batch-name', 'Enter');
    await expect.poll(
        () => page.evaluate(async () => (await dbGetAll('store_batches')).map((b) => b.name)),
        { message: 'new batch via Enter action is created' },
    ).toContain('Smoke batch');
});

test('store: price refresh shows the price, or that nothing is for sale', async ({ page }) => {
    let stats = { lowest_price: { value: 12.5, currency: 'EUR' }, num_for_sale: 3 };
    await page.route('https://api.discogs.com/marketplace/stats/**', (route) => route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(stats),
    }));
    await navTo(page, 'store');
    const cell = page.locator('#median-cell-1');
    await expect(cell).toHaveText('—');
    await page.locator('button[title="Refresh price"]').first().click();
    await expect(cell).toHaveText('EUR 12.50');

    // Nothing listed: Discogs sends lowest_price null. Not the never-fetched dash.
    stats = { lowest_price: null, num_for_sale: 0, blocked_from_sale: false };
    await page.locator('button[title="Refresh price"]').first().click();
    await expect(cell).toHaveText('None for sale');
    await page.reload();
    await navTo(page, 'store');
    await expect(page.locator('#median-cell-1')).toHaveText('None for sale');
});

test('store: search keeps focus while typing a whole word', async ({ page }) => {
    await navTo(page, 'store');
    await page.locator('#store-search-input').click();
    await page.keyboard.type('A-001', { delay: 30 });
    await expect(page.locator('#store-search-input')).toHaveValue('A-001');
    await expect(page.locator('#store-search-input')).toBeFocused();
    await expect(page.locator('#serial-cell-1')).toHaveCount(1);
    // Caret stays where it was: insert in the middle.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('x');
    await expect(page.locator('#store-search-input')).toHaveValue('A-00x1');
});

test('store: assigning a batch defaults to the newest batch, or the current one', async ({ page }) => {
    await page.evaluate(async () => {
        await dbPut('store_batches', { name: 'Newer', created_at: '2026-02-01' });
        await dbPut('store_items', { id: 2, serial: 'A-002', store_status: 'active', batch_id: null });
        await dbPut('releases', { id: 2, title: 'R2', artist: 'A2', folder_ids: [] });
    });
    const batches = await page.evaluate(() => dbGetAll('store_batches'));
    const newest = Math.max(...batches.map((b) => b.id));
    const oldest = Math.min(...batches.map((b) => b.id));
    await navTo(page, 'store');

    await page.locator('button[data-on-click="storeAssignBatchModal"][data-args-click="[2,null]"]').click();
    await expect(page.locator('#batch-select')).toHaveValue(String(newest));
    await page.locator('button[data-on-click="storeConfirmAssignBatch"]').click();
    await expect.poll(() => page.evaluate(() => dbGet('store_items', 2).then((i) => i.batch_id))).toBe(newest);

    // A record already in an older batch keeps showing that one.
    await page.evaluate((id) => dbGet('store_items', 1).then((i) => dbPut('store_items', { ...i, batch_id: id })), oldest);
    await navTo(page, 'store');
    await page.locator('button[data-on-click="storeAssignBatchModal"][data-args-click="[1,' + oldest + ']"]').click();
    await expect(page.locator('#batch-select')).toHaveValue(String(oldest));
});

test('store: price guide shows prices, or says why Discogs refused', async ({ page }) => {
    let reply = { status: 200, body: { 'Very Good Plus (VG+)': { currency: 'EUR', value: 14.2 }, 'Mint (M)': { currency: 'EUR', value: 30 } } };
    await page.route('https://api.discogs.com/marketplace/price_suggestions/**', (route) => route.fulfill({
        status: reply.status,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify(reply.body),
    }));
    await navTo(page, 'store');
    const guide = page.locator('button[data-on-click="storePriceGuide"]').first();
    const panel = page.locator('#store-price-panel-1');

    await guide.click();
    await expect(panel).toContainText('Very Good Plus');
    await expect(panel).toContainText('EUR 14.20');
    await guide.click();   // closes

    // An account without seller settings (the friend's case).
    reply = { status: 422, body: { message: 'You must fill out your seller settings first.' } };
    await guide.click();
    await expect(panel).toContainText('seller settings filled in');
    await expect(panel.locator('a[href="https://www.discogs.com/settings/seller"]')).toHaveCount(1);
    await guide.click();

    reply = { status: 401, body: { message: 'You must authenticate to access this resource.' } };
    await guide.click();
    await expect(panel).toContainText('did not accept your token');
});

async function seedStore(page, items) {
    await page.evaluate(async (items) => {
        for (const it of items) {
            await dbPut('releases', { id: it.id, title: 'T' + it.id, artist: 'A' + it.id, year: 2000, country: 'Canada', format: 'Vinyl', folder_ids: [] });
            await dbPut('store_items', { serial: 'CA-' + String(it.id).padStart(3, '0'), store_status: 'active', batch_id: null, ...it });
        }
    }, items);
}

test('store: bulk refresh fetches every active row in the filtered table', async ({ page }) => {
    const asked = [];
    await page.route('https://api.discogs.com/marketplace/stats/**', (route) => {
        const id = Number(route.request().url().split('/').pop());
        asked.push(id);
        return route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
            body: JSON.stringify({ lowest_price: { value: id, currency: id % 2 ? 'USD' : 'EUR' }, num_for_sale: 1 }),
        });
    });
    await seedStore(page, [{ id: 501 }, { id: 502 }, { id: 503, store_status: 'sold' }]);
    await navTo(page, 'store');
    await page.fill('#store-search-input', 'CA-');
    const btn = page.locator('#store-bulk-btn');
    await expect(btn).toHaveText('Refresh 2 prices');
    await btn.click();
    await expect(page.locator('#median-cell-502')).toHaveText('EUR 502.00');
    await expect(page.locator('#median-cell-501')).toHaveText('USD 501.00');
    expect(asked.sort()).toEqual([501, 502]);   // sold 503 and the non-CA seed row are skipped
});

test('store: sold takes amount + currency, totals per currency, and can be undone', async ({ page }) => {
    await seedStore(page, [{ id: 601, median_price_currency: 'CAD' }, { id: 602, store_status: 'sold', sold_price: 'USD 10' }]);
    await navTo(page, 'store');
    await page.locator('button[data-on-click="storeMarkSoldModal"][data-args-click="[601]"]').click();
    await expect(page.locator('#sold-currency-input')).toHaveValue('CAD');
    await page.fill('#sold-amount-input', '25.5');
    await page.press('#sold-amount-input', 'Enter');
    await expect(page.locator('.stat-count')).toContainText('2 sold · CAD 25.50 · USD 10.00 taken');
    const saved = await page.evaluate(() => dbGet('store_items', 601));
    expect(saved).toMatchObject({ store_status: 'sold', sold_amount: 25.5, sold_currency: 'CAD', sold_price: 'CAD 25.50' });

    await page.locator('button[data-on-click="storeUnsell"][data-args-click="[601]"]').click();
    await expect(page.locator('.stat-count')).toContainText('1 sold · USD 10.00 taken');
    expect(await page.evaluate(() => dbGet('store_items', 601))).toMatchObject({ store_status: 'active', sold_amount: null, sold_price: null });
});

test('store: remove from store keeps the record in the collection', async ({ page }) => {
    await seedStore(page, [{ id: 701 }, { id: 702 }]);
    await navTo(page, 'store');
    await page.locator('button[data-on-click="storeRemoveConfirm"][data-args-click^="[701,"]').click();
    await page.locator('button[data-on-click="storeConfirmRemoveFromStore"]').click();
    await expect(page.locator('#serial-cell-701')).toHaveCount(0);
    expect(await page.evaluate(() => dbGet('releases', 701))).toBeTruthy();

    await page.locator('button[data-on-click="storeRemoveConfirm"][data-args-click^="[702,"]').click();
    await page.locator('button[data-on-click="storeConfirmRemove"]').click();
    await expect(page.locator('#serial-cell-702')).toHaveCount(0);
    expect(await page.evaluate(() => dbGet('releases', 702))).toBeFalsy();
});

test('store: print totals lowest prices per currency', async ({ page, context }) => {
    await seedStore(page, [
        { id: 801, median_price: 10, median_price_currency: 'USD' },
        { id: 802, median_price: 5, median_price_currency: 'EUR' },
        { id: 803, median_price: 2.5, median_price_currency: 'USD' },
    ]);
    await navTo(page, 'store');
    await page.evaluate(() => { window.print = () => {}; });
    const popup = context.waitForEvent('page');
    await page.locator('button[data-on-click="storePrintAll"]').click();
    const w = await popup;
    await w.evaluate(() => { window.print = () => {}; });
    await expect(w.locator('.footer')).toContainText('Total lowest value: EUR 5.00 · USD 12.50');
});

test('backup: export button present', async ({ page }) => {
    await navTo(page, 'backup');
    await expect(page.locator('button[data-on-click="exportFullBackup"]')).toHaveCount(1);
});
