import { assert, newDb, part, lots, routes, unchanged, save } from './lib.mjs';
const oldLine = { id: 'obl_1', partNumber: 'P-1', description: 'Widget', cost: 2, price: 3, quantity: 5, date: '2026-01-01', createdPart: false };
const db = newDb([part(5, { openingLots: [{ ...oldLine }], openingBaseline: 5 })]);
const api = routes(db);
const item = db.inventory[0];
assert.equal(api.lines()[0].supplierId, '');
assert.equal(api.lines()[0].supplierName, '');
unchanged(db, () => api.edit('obl_1', { quantity: 6 }), 400);
assert.equal(api.edit('obl_1', { quantity: 4, supplierId: '' }).code, 200);
assert.deepEqual(lots(item), [[null, 4]]);
assert.equal(api.edit('obl_1', { supplierId: 'sup_a' }).code, 200);
assert.deepEqual(lots(item), [['sup_a', 4]]);
// a second line for a part with an old line; the old stock stays
const db2 = newDb([part(5, { openingLots: [{ ...oldLine }], openingBaseline: 5 })]);
assert.equal(routes(db2).add(2, 'sup_b').code, 201);
assert.deepEqual(lots(db2.inventory[0]), [[null, 5], ['sup_b', 2]]);
assert.equal(db2.inventory[0].openingBaseline, 7);
// save: records without lots stay as they are, a null record does no harm, lots follow the figure
const data = { inventory: [null, { id: 'x', quantity: 2 }, part(1, { supplierLots: [{ supplierId: 'sup_a', supplierName: 'Alpha Parts', quantity: 3, reserved: 0 }] })] };
save(data);
assert.deepEqual(data.inventory[1], { id: 'x', quantity: 2 });
assert.deepEqual(lots(data.inventory[2]), [['sup_a', 1]]);
console.log('ok old-records');
