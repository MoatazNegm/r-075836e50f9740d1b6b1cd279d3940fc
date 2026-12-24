// Shared setup for the scenarios: runs the region texts of server-stock.js with made-up data.
import assert from 'node:assert/strict';
import * as stock from '../shared/supplierStock.js';
import * as owned from '../shared/ownedLots.js';
import { regions, run, reply } from '../harness/regions.mjs';
export { assert, stock };
const R = regions(new URL('../server-stock.js', import.meta.url));
const libs = { ...stock, ...owned };
export const newDb = (inventory = []) => ({ suppliers: [{ id: 'sup_a', name: 'Alpha Parts' }, { id: 'sup_b', name: 'Beta Tools' }], inventory, orders: [] });
export const part = (quantityInStock, extra = {}) => ({ id: 'inv_1', sku: 'P-1', description: 'Widget', quantityInStock, quantityReserved: 0, logs: [], ...extra });
export const lots = (item) => (item.supplierLots || []).map(l => [l.supplierId, l.quantity]);

export function save(db) {
    run(R.r00 + '\nreturn writeDb(data, "tx");', { ...libs, data: db, cnpTx: { path: 'tx' } });
}
export function list(db) {
    const get = run(R.r03 + '\n};\nreturn getCollection;', { ...libs, getDb: () => db });
    const res = reply();
    res.json = (body) => { res.body = body; return res; };
    get('inventory')({ headers: {} }, res);
    return res.body;
}
export function create(db, body, col = 'inventory') {
    const res = reply();
    const item = run(R.r05 + '\nreturn newItem;', { ...libs, col, db, res, req: { body, headers: {} } });
    return res.sent ? res : { code: 200, item };
}
export function update(db, oldItem, body, col = 'inventory') {
    const res = reply();
    const item = run(R.r07 + '\nreturn updated;', { ...libs, col, db, res, oldItem, user: 'tester', req: { body, headers: {} } });
    return res.sent ? res : { code: 200, item };
}
export function routes(db) {
    const map = {};
    const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map(m => [m, (path, fn) => { map[`${m} ${path}`] = fn; }]));
    const scope = { ...libs, app, getDb: () => db, readDb: () => db, writeDb: () => true, finRolesOf: () => ['admin'], isAdminUser: () => true, r50Settings: () => ({}), r2w: (n) => n, crypto: globalThis.crypto && { randomBytes: () => ({ toString: () => Math.random().toString(16).slice(2, 10) }) } };
    run(R.r11 + '\n' + R.r12, scope);
    const call = (key, body = {}, params = {}) => { const res = reply(); map[key]({ body, params, headers: { 'x-user': 'tester' } }, res); return res; };
    const base = '/api/v1/inventory/opening-balance';
    return {
        adjust: (body) => call('post /api/v1/inventory/adjust', body),
        add: (quantity, supplierId, extra = {}) => call(`post ${base}`, { partNumber: 'P-1', description: 'Widget', cost: 2, price: 3, quantity, supplierId, ...extra }),
        edit: (lineId, body) => call(`put ${base}/:lineId`, body, { lineId }),
        remove: (lineId) => call(`delete ${base}/:lineId`, {}, { lineId }),
        lines: () => call(`get ${base}`).body.lines,
    };
}
export function refused(res, code) {
    assert.equal(res.code, code, JSON.stringify(res.body));
    assert.ok(res.body.error && res.body.errorAr, 'refusal has both texts');
}
export function unchanged(db, fn, code) {
    const before = JSON.stringify(db);
    refused(fn(), code);
    assert.equal(JSON.stringify(db), before);
}
