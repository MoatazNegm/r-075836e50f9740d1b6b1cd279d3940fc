// the table of figures below zero in TASK.md
import { assert, newDb, part, lots, routes, update } from './lib.mjs';
const A = { supplierId: 'sup_a' };
let r = update(newDb(), part(-3), { quantityInStock: 5, ...A });
assert.equal(r.item.quantityInStock, 5);
assert.deepEqual(lots(r.item), [['sup_a', 5]]);
r = update(newDb(), part(-3), { quantityInStock: -1, ...A });
assert.equal(r.item.quantityInStock, -1);
assert.deepEqual(lots(r.item), []);
for (const [delta, after, want] of [[5, 2, [['sup_a', 2]]], [2, -1, []], [-3, -3, []]]) {
    const db = newDb([part(-3)]);
    assert.equal(routes(db).adjust({ id: 'inv_1', delta, ...A, supplierId: delta > 0 ? 'sup_a' : undefined }).code, 200);
    assert.equal(db.inventory[0].quantityInStock, after);
    assert.deepEqual(lots(db.inventory[0]), want);
    assert.match(db.inventory[0].logs.at(-1).message, new RegExp(`from -3 to ${after} `));
}
const db = newDb([part(-3)]);
assert.equal(routes(db).add(4, 'sup_a').code, 201);
assert.equal(db.inventory[0].quantityInStock, 1);
assert.deepEqual(lots(db.inventory[0]), [['sup_a', 1]]);
const low = newDb([part(-10)]);
const api = routes(low);
const id = api.add(4, 'sup_a').body.line.id;
assert.equal(api.edit(id, { quantity: 5 }).code, 200);
assert.equal(low.inventory[0].quantityInStock, -5);
assert.equal(api.edit(id, { description: 'other' }).code, 200);
console.log('ok below-zero');
