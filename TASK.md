# Task: stock routes ask for the supplier and keep it

Work in `server-stock.js`. It is an extract: change it only between BEGIN/END markers, with small calls into the libraries;
import lines go into the region `imports`. `shared/supplierStock.js` and `shared/ownedLots.js` are stand-ins for libraries written
elsewhere: use them, do not edit them (read their comments; signatures and results are final). CONTRACT.md is fixed: its part
"Requests" is what you build. r06 and r09 are there to be read; they need no change.

Each region must run on its own: do not define a helper in one region (or in `imports`) and use it in another. Shared code
belongs in a library you write; otherwise repeat the call.

Every refusal is `{error, errorAr}` (English and Arabic), changes nothing, and keeps the role checks as they are.

## Regions
- r00 (save): run `syncLots` on every record of `data.inventory` first, before anything else is done with the data. Records without
  `supplierLots` stay exactly as they are; a null record does no harm.
- r03 (stock list): each record gets `incomingEntries`, a list with one entry per part that makes up its `quantityIncoming`:
  `{orderId, poNumber, quantity, supplierId, supplierName}`; the supplier comes from the part's `supplierId` through the server's
  list (`null` and '' when it is not there). `quantityIncoming` stays as now; no incoming units = `[]`.
- r05 (create):
  - `orders`: drop client-sent `takenSupplierLots` and `supplierLots` from the order, its lines and their parts, before anything
    else is done with it.
  - `inventory`: with a quantity above 0 (`quantityInStock`, or the old field `quantity`) `supplierId` is required and must be on
    the list, else 400. The units go into that supplier's lot. `supplierId`, `supplierName` and `supplierLots` sent by the client
    are never stored on the record. With quantity 0 or none no supplier is asked for.
- r07 (update):
  - `orders`: `takenSupplierLots` and `supplierLots` at the top of the order keep the stored value (none stored = dropped).
  - `inventory`: `supplierLots`, `supplierId`, `supplierName` keep the stored value (none stored = dropped). If the request raises the
    stock figure, `supplierId` is required (400) and the difference goes into that supplier's lot. A request that lowers it or
    leaves it needs no supplier. The stored record itself (`oldItem`) is not changed. A record that has only the old field
    `quantity` is raised by `quantity` in the same way.
- r11 (adjust): delta above 0 needs `supplierId` (400) and goes into that lot; delta below 0 may name one: then exactly that many
  units leave that lot, 400 if it holds fewer. Without one, units are taken as now (not below 0).
- r12 (opening balance): as in the contract.
  - POST: `supplierId` required (400). A second line of the same part for another supplier is allowed, the same supplier is 409.
    The line stores `supplierId` and `supplierName` (from the server's list). Stock that is already there stays.
  - `openingBaseline`: with one line as now. When a second line is added it grows by the quantity of that line; when one of
    several lines is removed it falls by that line's quantity; with the last line it is deleted, as now.
  - PUT: may change `supplierId` (must be on the list, else 400; another line of the part already has it, 409). The units move to
    the new supplier's lot. Moving, lowering and DELETE need the line's supplier's lot to still hold the units, else 409. Old
    lines have no supplier: they can be lowered (from the unrecorded lot) or given a supplier; raising one without a supplier is
    400. Sending the supplier the line already has is no change and is not checked.
  - GET and all replies show `supplierId` and `supplierName` on each line, '' for old lines.

## A stock figure below zero (important)
A record can already hold a figure below zero. Every path that adds starts from the stored figure, never from zero, and the
supplier's lot gets only what is above zero:

| in stock | action, supplier A | in stock after | lots after |
|---|---|---|---|
| -3 | `PUT` quantityInStock 5 | 5 | A 5 |
| -3 | `PUT` quantityInStock -1 | -1 | none |
| -3 | adjust +5 | 2 (the log says "from -3 to 2") | A 2 |
| -3 | adjust +2 | -1 (the log says "from -3 to -1") | none |
| -3 | opening line of 4 | 1 | A 1 |

An adjustment below 0 on such a record never raises the figure: it stays as stored, and the log names the same figure.
Such an adjustment is accepted (200) and logged "from -3 to -3". The check against the reserved units stays as now: it compares
max(0, the new figure).

## Success
`test/` holds at least 6 scenarios, all passing with `node test/<file>.mjs`: create and raise with, without and with an unknown
supplier; adjust up and down; opening lines of two suppliers, move, lower, remove; refusals change nothing; old records without
lots; the table above. `harness/regions.mjs` runs the text of a region (see its comments). List your import lines in your reply. If
a stock path needs code that is not in the extract, say so.
