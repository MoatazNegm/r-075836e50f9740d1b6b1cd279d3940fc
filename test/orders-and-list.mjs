import { assert, newDb, part, create, update, list } from './lib.mjs';
const db = newDb([part(0), part(2, { id: 'inv_2', sku: 'P-2', description: 'Other', supplierLots: [{ supplierId: 'sup_a', supplierName: 'Alpha Parts', quantity: 2, reserved: 0 }] })]);
const bad = [{ supplierId: 'z', quantity: 1 }];
const r = create(db, { supplierLots: bad, takenSupplierLots: bad, items: [null, { supplierLots: bad, components: [{ takenSupplierLots: bad }, null] }] }, 'orders');
assert.ok(!JSON.stringify(r.item).includes('SupplierLots') && !JSON.stringify(r.item).includes('supplierLots'));
const u = update(db, { id: 'o1', supplierLots: [1] }, { supplierLots: bad, takenSupplierLots: bad }, 'orders');
assert.deepEqual(u.item.supplierLots, [1]);
assert.equal(u.item.takenSupplierLots, undefined);
db.orders = [{ id: 'o1', status: 'OPEN', items: [{ components: [
    { source: 'PROCUREMENT', status: 'ORDERED', description: 'widget ', quantity: 5, receivedQty: 1, supplierId: 'sup_b', poNumber: 'PO-7' },
    { source: 'PROCUREMENT', status: 'ORDERED', description: 'Widget', quantity: 2 }, null] }] }];
const rows = list(db);
assert.equal(rows[0].quantityIncoming, 6);
assert.deepEqual(rows[0].incomingEntries, [
    { orderId: 'o1', poNumber: 'PO-7', quantity: 4, supplierId: 'sup_b', supplierName: 'Beta Tools' },
    { orderId: 'o1', poNumber: '', quantity: 2, supplierId: null, supplierName: '' }]);
assert.deepEqual(rows[1].incomingEntries, []);
assert.deepEqual(rows[1].supplierLots, db.inventory[1].supplierLots);
console.log('ok orders-and-list');
