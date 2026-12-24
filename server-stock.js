// EXTRACT of a large file. Only the marked regions are real; edit inside them only, keep the marker lines.
// Everything else of the file exists unchanged around them (do not redefine names used but not shown here).
// Put your import lines in the region "imports"; the names of the libraries are used as they are (no renaming).

// ==== BEGIN imports ====
import { syncLots, receiveLot, takeLots, lotQuantity, supplierRef, supplierRefusal } from './shared/supplierStock.js';
import { dropClientLots, keepStoredLots } from './shared/ownedLots.js';
// ==== END imports ====

// ==== BEGIN r00 (save) ====
const writeDb = (data, customPath = null, opts = {}) => {
  if (data && Array.isArray(data.inventory)) data.inventory.forEach(r => syncLots(r)); // supplier lots follow the stock figures
  const targetPath = customPath || DB_PATH;
  if (cnpTx && cnpTx.path === targetPath) { cnpTx.db = data; return true; } // R47: kept in the open CnP transaction
  const isLive = targetPath === DB_PATH;
  if (isLive && !opts.force) {
    if (persistState.readOnly) {
      console.error(`[Persistence] Live write refused: read-only (${persistState.readOnlyReason}).`);
      return false;
    }
    if (persistState.nsvc04.enabled) {
      const shrink = findShrink(persistState.lastRemoteCounts, countRecords(data));
      if (shrink) {
        recordRefusal('Live write', shrink);
        return false;
      }
    }
  }
  const bakPath = targetPath + '.local.bak';
  const content = JSON.stringify(data, null, 2);
  try {
    const tmpPath = targetPath + '.tmp';
    fs.writeFileSync(tmpPath, content, 'utf8');
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (renameErr) {
      // Fallback for Windows / OneDrive filesystem locks
      fs.writeFileSync(targetPath, content, 'utf8');
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    if (isLive) persistState.localCounts = countRecords(data);

    // Trigger background sync to cloud (serialized per target; restore routes await it via awaitPush)
    schedulePush(data, targetPath, opts).catch(() => {});

    try { fs.copyFileSync(targetPath, bakPath); } catch {}
    return true;
  } catch (err) {
    try {
      fs.writeFileSync(targetPath, content, 'utf8');
      try { fs.copyFileSync(targetPath, bakPath); } catch {}
      return true;
    } catch (fallbackErr) {
      console.error(`[DB] Write error on ${targetPath}:`, fallbackErr);
      return false;
    }
  }
};
// ==== END r00 ====

// ==== BEGIN r03 (list) ====
const getCollection = (col) => (req, res) => {
    const db = getDb(req);
    if (col === 'users') return res.json((db[col] || []).map(({ password, ...u }) => u));

    if (col === 'inventory') {
        // R30 ruling 19:06: incoming = ordered from a supplier (PO issued) and not yet received, per warehouse item
        const incMap = new Map();
        const incParts = new Map(); // one entry per part that makes up quantityIncoming
        (db.orders || []).forEach(o => {
            if (isStockOrder(o) && false) return;
            if ([OrderStatus.REJECTED, OrderStatus.FULFILLED].includes(o.status)) return;
            (o.items || []).forEach(it => {
                if (it.productionType === 'OUTSOURCING') return;
                partListOf(it).forEach(c => {
                    if (!c || c.source !== 'PROCUREMENT' || !['ORDERED', 'ORDERED_FOR_STOCK', 'PARTIALLY_RECEIVED'].includes(c.status)) return; // ERP-NULL-PART (O1)
                    const left = (Number(c.quantity) || 0) - (Number(c.receivedQty) || 0);
                    if (left <= 0) return;
                    const key = String(c.description || '').trim().toLowerCase();
                    incMap.set(key, (incMap.get(key) || 0) + left);
                    const from = supplierRef(db.suppliers, c.supplierId);
                    if (!incParts.has(key)) incParts.set(key, []);
                    incParts.get(key).push({ orderId: o.id, poNumber: c.poNumber || '', quantity: left, supplierId: from ? from.id : null, supplierName: from ? from.name : '' });
                });
            });
        });
        return res.json((db[col] || []).map(i => { const key = String(i.description || '').trim().toLowerCase(); return { ...i, quantityIncoming: incMap.get(key) || 0, incomingEntries: incParts.get(key) || [] }; }));
    }

    if (col === 'customers') {
        const orders = db.orders || [];
        return res.json((db[col] || []).map(c => computeCustomerWallet(c, orders, db.supplierPayments || [], db)));
    }

    if (col === 'orders') {
        const settings = resolveSettings(db, isSandbox(req));
        const allOrders = db[col] || [];
        { const hd = String(req.headers['x-sandbox-today'] || '').slice(0, 10); const today = (isSandbox(req) && /^\d{4}-\d{2}-\d{2}$/.test(hd)) ? hd : new Date().toISOString().slice(0, 10);
          if (sweepContractStarts(db, today)) { try { writeDb(db, getDbPath(req)); } catch (e) { console.error('[sweep]', e.message); } } }
        return res.json(allOrders.map(o => withBlanketDrawdown(calculateOrderHealth(o, settings), allOrders)));
    }

    // Decrypt sensitive settings before sending to frontend (inheriting live AI settings in sandboxes)
    if (col === 'settings') {
        relayWrapJson(req, res); // R37: no relay password in the reply
        settingsSecretsWrapJson(res); // ERP-R37-SETTINGSLEAK: saved secrets go out as '' plus a set / not set flag
        const settingsList = db[col] || [];
        const resolved = resolveSettings(db, isSandbox(req));
        if (settingsList.length === 0) {
            return res.json([blanknsvc07KeyEchoes({ ...resolved, nsvc10Config: maskOpenAiConfig(withOpenAiModels(resolved.nsvc10Config)), nsvc08Config: masknsvc07Config(getEffectivensvc07Config(req)) }, nsvc08KeysFor(req))]);
        }
        const ck = nsvc08KeysFor(req);
        return res.json(settingsList.map(s => {
            const dec = decryptSettings(s);
            const liveAi = isSandbox(req) ? getLiveAiSettings() : null;
            return blanknsvc07KeyEchoes({
                ...resolved,
                ...dec,
                aiProvider: effectiveAiProvider(req, dec.aiProvider || resolved.aiProvider),
                nsvc12Config: liveAi ? liveAi.nsvc12Config : (dec.nsvc12Config || resolved.nsvc12Config),
                nsvc10Config: maskOpenAiConfig(liveAi ? liveAi.nsvc10Config : withOpenAiModels(dec.nsvc10Config || resolved.nsvc10Config)),
                nsvc08Config: masknsvc07Config(getEffectivensvc07Config(req)),
                storageBackend: resolved.storageBackend,
                nsvc02Config: nsvc02ConfigForReply(resolved.nsvc02Config)
            }, ck);
        }));
    }

    res.json(db[col] || []);
};

const getItemFromCollection = (col) => (req, res) => {
    const db = getDb(req);
// ==== END r03 ====

// ==== BEGIN r05 (create-from-request) ====
    let newItem = { id: `${col}_${Date.now()}`, ...req.body };
    if (col === 'orders') { dropClientLots(newItem); keepStoredLots([], newItem.items); } // supplier lots are server-owned
    if (col === 'inventory') { // stock comes from a known supplier; the lot fields are written by the server only
        const units = Number(newItem.quantityInStock !== undefined ? newItem.quantityInStock : newItem.quantity) || 0;
        const supplierId = newItem.supplierId;
        delete newItem.supplierId; delete newItem.supplierName; delete newItem.supplierLots;
        if (units > 0) {
            const refusal = supplierRefusal(db.suppliers, supplierId);
            if (refusal) return res.status(400).json(refusal);
            newItem.quantityInStock = 0;
            receiveLot(newItem, supplierRef(db.suppliers, supplierId), units);
        }
    }
    if (col === 'orders') delete newItem.keptSupplierPos; // v1.0001218: server-owned (reopen of a cancelled order)
    if (col === 'orders') delete newItem.movedLeftoverShared; // v1.0001223: server-owned share-model marker (validator 17 G3d)
    if (col === 'orders') { delete newItem.surplusAtSpread; delete newItem.surplusAtSpreadLE; } // v1.0001225: server-owned (validator 19 G3f)
    if (col === 'orders') delete newItem.voidedPayments; // R35 round 2 (G1): server-owned (cancel-payment only)
    if (col === 'orders') delete newItem.reopenHistory; // R36 round 2 (calc G5): server-owned (rollback-to-logged only)
    if (col === 'orders') delete newItem[ALLOC_USED_KEPT_F]; // v1.0001336 (ERP-1336-C1): server-owned record of used allocated units
    if (col === 'orders') delete newItem[ALLOC_HELD_CANCEL_F]; // v1.0001341 round 2 (ERP-1341-F2): server-owned record of held kept entries
    if (col === 'orders') delete newItem[ALLOC_LEFT_F]; // v1.0001344 (F4): server-owned record of in-transit entries that left the order
    if (col === 'orders' && Array.isArray(newItem.items)) exemptFlagsKeepStored([], newItem.items); // Round 1324 (ERP-IDLESS-PO-PART): server-owned exemption fields
    const poDroppedC = (col === 'orders' && Array.isArray(newItem.items)) ? poFieldsKeepStored([], newItem.items) : 0; // Round 1325 round 3 (money): a new part gets no client PO number / PO group
    const rcvOutC = []; // Round 1326 round 2 (validator 1326 M1, CR1): a new order's parts get no client receivedQty / receipt status (RECEIVED, STOCKED)
    if (col === 'orders' && Array.isArray(newItem.items)) newPartsServerFields([], newItem.items, { receiptOnly: true, out: rcvOutC });
    const lineCntC = (col === 'orders' && Array.isArray(newItem.items)) ? newLinesServerCounts([], newItem.items) : 0; // v1.0001336 (ERP-1336-C2): no client made / hub-received count on a new order
    if (col === 'orders' && Array.isArray(newItem.items)) { const sdC = stockDupPartRefusal(null, newItem.items, isStockOrder(newItem)); if (sdC) return res.status(400).json(sdC); } // Round 1325 (ERP-STOCK-DUPPART-ALLOC)
// ==== END r05 ====

// ==== BEGIN r06 (create) ====
        newItem = processedOrderInternal(newItem, db, user, true, null);
        // R34 round 13 (validator 12, defect 1): a new order never moves an existing call-off to another contract (e.g. a new contract
        // whose internal number equals the customer reference another call-off is linked by).
        { const sh = blanketLinkShiftRefusal(blanketLinkMap(db.orders || []), [...(db.orders || []), newItem], newItem.id, true); if (sh) return res.status(400).json({ error: sh }); }
        { const dlc = droppedLineCountsLogText(lineCntC); if (dlc) { newItem.logs = Array.isArray(newItem.logs) ? newItem.logs : []; newItem.logs.push(createAuditLog(dlc, newItem.status, user)); } } // v1.0001336 (ERP-1336-C2)
        { const dl = droppedFieldsLogText(poDroppedC, reallyDroppedCount(rcvOutC, newItem.items)); if (dl) { newItem.logs = Array.isArray(newItem.logs) ? newItem.logs : []; newItem.logs.push(createAuditLog(dl, newItem.status, user)); } } // Round 1326 (ERP-PART-RECEIVED-CLIENT (3))
        reconcileInventory(null, newItem, db);
    }

    if (col === 'inventory') { delete newItem.openingLots; delete newItem.openingBaseline; } // R50: opening lines only through /api/v1/inventory/opening-balance
    if (['customers', 'suppliers', 'inventory', 'users', 'userGroups', 'settings'].includes(col)) {
        if (!newItem.logs) newItem.logs = [createAuditLog('Entity registered', undefined, user)];
        if (col === 'suppliers' && !newItem.priceList) newItem.priceList = [];
    }
// ==== END r06 ====

// ==== BEGIN r07 (update-from-request) ====
    let updated = { ...oldItem, ...req.body };
    if (col === 'ledger') updated = ledgerAuditOnUpdate(oldItem, updated, req.body, user);
    // v1.0001218: the delivered supplier POs a reopened cancelled order kept are server-owned (only reject-order / rollback-to-logged write them).
    if (col === 'orders') { if (oldItem.keptSupplierPos !== undefined) updated.keptSupplierPos = oldItem.keptSupplierPos; else delete updated.keptSupplierPos; }
    // v1.0001223 (validator 17 G3d): the share-model marker is server-owned as well (only rollback-to-logged / cancel-payment write it).
    if (col === 'orders') { if (oldItem.movedLeftoverShared !== undefined) updated.movedLeftoverShared = oldItem.movedLeftoverShared; else delete updated.movedLeftoverShared; }
    // v1.0001225 (validator 19 G3f): the marked payments' surplus of the latest reopen is server-owned too
    if (col === 'orders') ['surplusAtSpread', 'surplusAtSpreadLE'].forEach(k => { if (oldItem[k] !== undefined) updated[k] = oldItem[k]; else delete updated[k]; });
    // R35 round 2 (G1): the voided payments (dated history for Finance > Account Status) are server-owned (cancel-payment only)
    if (col === 'orders') { if (oldItem.voidedPayments !== undefined) updated.voidedPayments = oldItem.voidedPayments; else delete updated.voidedPayments; }
    if (col === 'orders') { if (oldItem.reopenHistory !== undefined) updated.reopenHistory = oldItem.reopenHistory; else delete updated.reopenHistory; } // R36 round 2 (calc G5)
    if (col === 'orders') { if (oldItem[ALLOC_USED_KEPT_F] !== undefined) updated[ALLOC_USED_KEPT_F] = JSON.parse(JSON.stringify(oldItem[ALLOC_USED_KEPT_F])); else delete updated[ALLOC_USED_KEPT_F]; } // v1.0001336 (ERP-1336-C1)
    if (col === 'orders') { if (oldItem[ALLOC_HELD_CANCEL_F] !== undefined) updated[ALLOC_HELD_CANCEL_F] = JSON.parse(JSON.stringify(oldItem[ALLOC_HELD_CANCEL_F])); else delete updated[ALLOC_HELD_CANCEL_F]; } // v1.0001341 round 2 (ERP-1341-F2)
    if (col === 'orders') { if (oldItem[ALLOC_LEFT_F] !== undefined) updated[ALLOC_LEFT_F] = JSON.parse(JSON.stringify(oldItem[ALLOC_LEFT_F])); else delete updated[ALLOC_LEFT_F]; } // v1.0001344 (F4)
    if (col === 'orders') ['takenSupplierLots', 'supplierLots'].forEach(k => { if (oldItem[k] !== undefined) updated[k] = JSON.parse(JSON.stringify(oldItem[k])); else delete updated[k]; }); // server-owned
    if (col === 'inventory') {
        ['supplierLots', 'supplierId', 'supplierName'].forEach(k => { if (oldItem[k] !== undefined) updated[k] = JSON.parse(JSON.stringify(oldItem[k])); else delete updated[k]; }); // server-owned
        const figure = (r) => Number(r.quantityInStock !== undefined ? r.quantityInStock : r.quantity) || 0;
        const was = figure(oldItem), added = Math.round((figure(updated) - was) * 1000) / 1000;
        if (added > 0) { // a raise comes from a known supplier and goes into that supplier's lot
            const refusal = supplierRefusal(db.suppliers, req.body.supplierId);
            if (refusal) return res.status(400).json(refusal);
            updated.quantityInStock = was;
            receiveLot(updated, supplierRef(db.suppliers, req.body.supplierId), added);
        }
    }
// ==== END r07 ====

// ==== BEGIN r09 (update-end) ====
        if (updated.isBlacklisted !== oldItem.isBlacklisted) {
            updated.logs.push(createAuditLog(`${updated.isBlacklisted ? 'Blacklisted' : 'Blacklist Removed'}: ${updated.blacklistReason || 'Manual update'}`, undefined, user));
        }
    }

    if (['inventory', 'users', 'userGroups', 'settings'].includes(col)) {
        if (!updated.logs) updated.logs = [];
        updated.logs.push(createAuditLog('Record updated', undefined, user));
    }
    // R50: the opening lines of an inventory row are written only by /api/v1/inventory/opening-balance (a client echo never changes them)
    if (col === 'inventory') ['openingLots', 'openingBaseline'].forEach(f => { if (oldItem && oldItem[f] !== undefined) updated[f] = oldItem[f]; else delete updated[f]; });
    // R50: the admin switches of the opening balances are named in the Settings log
    if (col === 'settings' && oldItem) {
        [['showFinanceOpeningTab', 'Finance opening balance tab', 'shown', 'hidden', true], ['showInventoryOpeningTab', 'Inventory opening balance tab', 'shown', 'hidden', true], ['inventoryOpeningClosed', 'Inventory opening balance', 'closed', 'open', false]].forEach(([k, label, yes, no, def]) => {
            const was = oldItem[k] === undefined ? def : oldItem[k] === true, now = updated[k] === undefined ? def : updated[k] === true;
            if (was !== now) updated.logs.push(createAuditLog(`${label} ${now ? yes : no} by ${user}`, undefined, user));
        });
    }

    db[col][index] = updated;
    if (col === 'orders') settleStockParts(db, stockOrderIdsOf(oldItem, updated), user); // v1.0001345 round 2
    settleCapMovedStockMoney(db); // v1.0001343 (ERP-STOCKCANCEL-DELIVERED-ENTRY)
    if (writeDb(db, getDbPath(req))) {
        if (col === 'users' || col === 'userGroups') {
            syncAuthoritativeUsersToSandboxes(readDb(DB_PATH));
        }
        if (col === 'settings') return res.json({ ...updated, nsvc10Config: maskOpenAiConfig(withOpenAiModels(updated.nsvc10Config)), nsvc08Config: masknsvc07Config(updated.nsvc08Config) });
        res.json(col === 'users' ? (({ password, ...u }) => u)(updated) : updated);
    } else res.status(500).json({ error: "Update failed" });
};

// ==== END r09 ====

// ==== BEGIN r11 (adjust) ====
app.post('/api/v1/inventory/adjust', (req, res) => {
    const db = getDb(req);
    { const iw = inventoryWriteRefusal(req, db); if (iw) return res.status(403).json(iw); } // ERP-INV-WRITE-NOROLEGATE
    const user = req.headers['x-user'] || 'System';
    const { id, sku, delta, reason, supplierId } = req.body;
    const numDelta = Number(delta);
    if (!Number.isFinite(numDelta) || numDelta === 0) {
        return res.status(400).json({ error: "Non-zero numeric delta is required", errorAr: 'مرفوض: يجب إدخال فرق كمية رقمي غير صفري؛ لم يتغير شيء.' });
    }

    db.inventory = db.inventory || [];
    const item = db.inventory.find(it => it && ((id && it.id === id) || (sku && String(it.sku || '').trim().toLowerCase() === String(sku).trim().toLowerCase())));
    if (!item) return res.status(404).json({ error: "Inventory item not found", errorAr: 'مرفوض: صنف المخزون غير موجود؛ لم يتغير شيء.' });
    if (numDelta > 0) { const refusal = supplierRefusal(db.suppliers, supplierId); if (refusal) return res.status(400).json(refusal); }

    // TR11: the stock level lives in quantityInStock (quantity is the legacy field); adjusting only the legacy field changed nothing.
    const oldQty = Number(item.quantityInStock !== undefined ? item.quantityInStock : item.quantity) || 0;
    // a figure already below zero is never raised by taking units out
    const lowered = oldQty < 0 ? oldQty : Math.max(0, Math.round((oldQty + numDelta) * 1000) / 1000);
    // CX03: an adjustment may not take the stock below the quantity already reserved for orders.
    const reserved = Number(item.quantityReserved) || 0;
    if (numDelta < 0 && Math.max(0, lowered) < reserved) return res.status(400).json({ error: `Rejected: adjustment would leave ${Math.max(0, lowered)} on hand, below the ${reserved} reserved for orders`, errorAr: `مرفوض: سيترك التعديل ${Math.max(0, lowered)} في المخزون، أقل من ${reserved} المحجوزة للطلبات؛ لم يتغير شيء.` });
    if (numDelta > 0) {
        receiveLot(item, supplierRef(db.suppliers, supplierId), numDelta);
    } else {
        try { takeLots(item, -numDelta, supplierId === '' ? undefined : supplierId); } // null names the unrecorded lot
        catch (e) { return res.status(400).json({ error: e.message, errorAr: e.errorAr || 'مرفوض: لا تكفي كمية هذا المورد؛ لم يتغير شيء.' }); }
    }
    const newQty = Number(item.quantityInStock !== undefined ? item.quantityInStock : item.quantity) || 0;
    item.logs = item.logs || [];
    item.logs.push(createAuditLog(`Stock level adjusted from ${oldQty} to ${newQty} (delta: ${numDelta > 0 ? '+' : ''}${numDelta}). Reason: ${reason || 'Manual API adjustment'}`, undefined, user));

    if (writeDb(db, getDbPath(req))) {
        res.json(item);
    } else {
        res.status(500).json({ error: "Failed to adjust inventory stock" });
    }
});

// ==== END r11 ====

// ==== BEGIN r12 (opening-balance) ====
const r50FinShown = (db, req) => r50Settings(db, req).showFinanceOpeningTab !== false;
const r50InvShown = (db, req) => r50Settings(db, req).showInventoryOpeningTab !== false;
const r50InvClosed = (db, req) => r50Settings(db, req).inventoryOpeningClosed === true;
const R50_FIN_HIDDEN = { error: 'Refused: the finance opening balance (Finance > Initial Balances) is hidden by the administrator in Settings; nothing was changed.', errorAr: 'مرفوض: الأرصدة الافتتاحية للمالية مخفية من المسؤول في الإعدادات؛ لم يتغير شيء.' };
const R50_INV_HIDDEN = { error: 'Refused: the inventory opening balance is hidden by the administrator in Settings; nothing was changed.', errorAr: 'مرفوض: الرصيد الافتتاحي للمخزون مخفي من المسؤول في الإعدادات؛ لم يتغير شيء.' };
const R50_INV_CLOSED = { error: 'Refused: the inventory opening balance is closed by the administrator (Settings); nothing was changed.', errorAr: 'مرفوض: الرصيد الافتتاحي للمخزون مغلق من المسؤول (الإعدادات)؛ لم يتغير شيء.' };
// who may: write = admin, management or a role the Inventory & Hub screen is shown to (settings roleMappings.inventory, default
// ['inventory']; roles of the user's groups count, as the hub release gate r49InventoryRoleRefusal); read = those plus finance.
const r50Access = (req, db) => {
    const roles = new Set(finRolesOf(req));
    const name = String(req.headers['x-user'] || '').trim().toLowerCase();
    const find = (d) => ((d && d.users) || []).find(u => String(u.username || '').toLowerCase() === name);
    const live = readDb(DB_PATH);
    const user = name ? (find(live) || find(db)) : null;
    const groups = (live.userGroups && live.userGroups.length) ? live.userGroups : (db.userGroups || []);
    if (user) groups.forEach(g => { if ((user.groupIds || []).includes(g.id)) (g.roles || []).forEach(r => roles.add(r)); });
    const map = (r50Settings(db, req).roleMappings || {}).inventory;
    const invRoles = Array.isArray(map) && map.length ? map : ['inventory'];
    const admin = isAdminUser(req) || roles.has('admin');
    const write = admin || roles.has('management') || invRoles.some(r => roles.has(r));
    return { write, read: write || roles.has('finance'), admin, invRoles };
};
// ERP-INV-WRITE-NOROLEGATE (critical, permissions + stored stock; V-R50 N8): the Inventory row writes had no role check, so any caller
// (sales, crm, finance ...) changed the quantity on hand, cost, price or reserved quantity of a part (POST /api/v1/inventory/adjust 200).
// Who may write an Inventory row through POST /api/v1/inventory (Inventory > Add item), PUT /api/v1/inventory/:id,
// POST /api/v1/inventory/adjust and DELETE /api/v1/inventory/:id: the same people as the inventory opening balance (r50Access: admin,
// management, the roles the Inventory & Hub screen is shown to, settings roleMappings.inventory, default ['inventory']; roles of the
// user's groups count where the identity gate lets the user through). Reads are unchanged. Stock moved by order work (reception, hub,
// stock take, dispatch, cancel) keeps its own action gates and does not use these routes. A caller with no role gets the no-role text.
// Refused = 403 in English and Arabic, nothing changed.
const inventoryWriteRefusal = (req, db) => {
    const a = r50Access(req, db);
    if (a.write) return null;
    const nr = finRolesOf(req).length === 0 ? noRoleRefusal(req, []) : null;
    if (nr) return { error: nr, errorAr: 'مرفوض: مستخدمك ليس له دور، فلا يمكنه تغيير المخزون. اطلب من المسؤول تعيين دور (الإعدادات > المستخدمون). لم يتغير شيء.' };
    return {
        error: `Refused: Inventory rows (quantity on hand, cost, price, reserved) are written by the inventory roles (${a.invRoles.join(', ')}), management or an admin; nothing was changed.`,
        errorAr: 'مرفوض: صفوف المخزون (الكمية المتاحة والتكلفة والسعر والمحجوز) تكتبها أدوار المخزون أو الإدارة أو المسؤول فقط؛ لم يتغير شيء.'
    };
};
const r50Refuse =(res, status, en, ar) => res.status(status).json({ error: en, errorAr: ar || en });
const r50FieldAr = { 'part number': 'رقم الصنف', 'part description': 'وصف الصنف', unit: 'الوحدة', cost: 'التكلفة', price: 'السعر', quantity: 'الكمية' };
const r50Bad = (name, en, ar) => ({ error: `Refused: the ${name} ${en}; nothing was changed.`, errorAr: `مرفوض: الحقل «${r50FieldAr[name] || name}» ${ar}؛ لم يتغير شيء.` });
const r50Text = (v, name, max, required) => {
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return required ? r50Bad(name, 'is required', 'مطلوب') : { v: undefined };
    if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) return r50Bad(name, 'must be text', 'يجب أن يكون نصا');
    const s = String(v).trim();
    if (s.length > max) return r50Bad(name, `is longer than ${max} characters`, `أطول من ${max} حرفا`);
    return { v: s };
};
// a JSON number or a plain decimal text; money: >= 0, at most 2 decimals; quantity: whole units (ruling: no fractional receipts), > 0
const r50Num = (v, name, qty) => {
    let n;
    if (typeof v === 'number') n = v;
    else if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) n = Number(v);
    else return r50Bad(name, 'must be a number', 'يجب أن يكون رقما');
    if (!Number.isFinite(n) || n < 0) return r50Bad(name, 'must be zero or more', 'يجب أن يكون صفرا أو أكثر');
    if (qty) {
        if (n <= 0) return r50Bad(name, 'must be more than zero', 'يجب أن يكون أكبر من صفر');
        if (!Number.isInteger(n)) return r50Bad(name, 'must be a whole number of units', 'يجب أن يكون عددا صحيحا من الوحدات');
        if (n > 1e9) return r50Bad(name, 'is too large', 'أكبر من الحد المسموح');
    } else {
        if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return r50Bad(name, 'has more than 2 decimals', 'فيه أكثر من منزلتين عشريتين');
        if (n > 1e12) return r50Bad(name, 'is too large', 'أكبر من الحد المسموح');
        n = Math.round(n * 100) / 100;
    }
    return { n };
};
const r50OnHand = (item) => Number(item.quantityInStock !== undefined ? item.quantityInStock : item.quantity) || 0;
// why the stock of this row is no longer the untouched opening (null = untouched)
const r50InUse = (db, item) => {
    const ref = (db.orders || []).find(o => (o.items || []).some(it => partListOf(it).some(c => isPartObject(c) && c.inventoryItemId === item.id)));
    if (ref) return `its stock is taken by order ${ref.internalOrderNumber || ref.customerReferenceNumber || ref.id}`;
    const rs = Number(item.quantityReserved) || 0;
    if (rs > 0) return `${rs} of its units are reserved for orders`;
    const base = Number(item.openingBaseline);
    if (Number.isFinite(base) && r50OnHand(item) < base) return `stock moved out after the opening (on hand ${r50OnHand(item)}, opening left ${base})`;
    return null;
};
const r50View = (db, item, lot) => {
    const why = r50InUse(db, item);
    return { ...lot, supplierId: lot.supplierId || '', supplierName: lot.supplierName || '', opening: true, inventoryItemId: item.id, sku: item.sku, onHand: r50OnHand(item), reserved: Number(item.quantityReserved) || 0, itemCost: Number(item.lastCost) || 0, itemPrice: item.sellingPrice !== undefined ? Number(item.sellingPrice) || 0 : null, locked: Boolean(why), lockReason: why || undefined };
};
const r50Find = (db, lineId) => {
    for (const item of (db.inventory || [])) {
        if (!item || !Array.isArray(item.openingLots)) continue;
        const lot = item.openingLots.find(l => l && l.id === lineId);
        if (lot) return { item, lot };
    }
    return null;
};
// writes: role, then visibility, then closed (403 / 403 / 409)
const r50WriteGate = (req, res, db) => {
    const a = r50Access(req, db);
    if (!a.write) { r50Refuse(res, 403, `Refused: the inventory opening balance is entered by the inventory roles (${a.invRoles.join(', ')}), management or an admin; nothing was changed.`, 'مرفوض: الرصيد الافتتاحي للمخزون يُدخل بأدوار المخزون أو الإدارة أو المسؤول؛ لم يتغير شيء.'); return false; }
    if (!r50InvShown(db, req)) { res.status(403).json(R50_INV_HIDDEN); return false; }
    if (r50InvClosed(db, req)) { res.status(409).json(R50_INV_CLOSED); return false; }
    return true;
};
app.get('/api/v1/inventory/opening-balance', (req, res) => {
    const db = getDb(req);
    const a = r50Access(req, db);
    if (!a.read) return r50Refuse(res, 403, 'Refused: the inventory opening balance is shown to the inventory roles, management, finance and admins.', 'مرفوض: الرصيد الافتتاحي للمخزون متاح لأدوار المخزون والإدارة والمالية والمسؤول.');
    const lines = [];
    (db.inventory || []).forEach(item => { if (item && Array.isArray(item.openingLots)) item.openingLots.forEach(l => { if (l) lines.push(r50View(db, item, l)); }); });
    lines.sort((x, y) => String(x.date).localeCompare(String(y.date)));
    const s = r50Settings(db, req);
    res.json({ lines, visible: s.showInventoryOpeningTab !== false, closed: s.inventoryOpeningClosed === true, canEdit: a.write && s.showInventoryOpeningTab !== false && s.inventoryOpeningClosed !== true, isAdmin: a.admin,
        totals: { lines: lines.length, quantity: lines.reduce((t, l) => t + (Number(l.quantity) || 0), 0), cost: r2w(lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.cost) || 0), 0)) } });
});
app.post('/api/v1/inventory/opening-balance', (req, res) => {
    const db = getDb(req);
    if (!r50WriteGate(req, res, db)) return;
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : null;
    if (!b) return r50Refuse(res, 400, 'Refused: send the part number, description, cost, price and quantity; nothing was changed.', 'مرفوض: أرسل رقم الصنف والوصف والتكلفة والسعر والكمية؛ لم يتغير شيء.');
    const pn = r50Text(b.partNumber, 'part number', 100, true); if (pn.error) return r50Refuse(res, 400, pn.error, pn.errorAr);
    const ds = r50Text(b.description, 'part description', 300, true); if (ds.error) return r50Refuse(res, 400, ds.error, ds.errorAr);
    const un = r50Text(b.unit, 'unit', 20, false); if (un.error) return r50Refuse(res, 400, un.error, un.errorAr);
    const co = r50Num(b.cost, 'cost', false); if (co.error) return r50Refuse(res, 400, co.error, co.errorAr);
    const pr = r50Num(b.price, 'price', false); if (pr.error) return r50Refuse(res, 400, pr.error, pr.errorAr);
    const qt = r50Num(b.quantity, 'quantity', true); if (qt.error) return r50Refuse(res, 400, qt.error, qt.errorAr);
    const noSupplier = supplierRefusal(db.suppliers, b.supplierId);
    if (noSupplier) return res.status(400).json(noSupplier);
    const supplier = supplierRef(db.suppliers, b.supplierId);
    db.inventory = Array.isArray(db.inventory) ? db.inventory : [];
    const key = pn.v.toLowerCase();
    let item = db.inventory.find(i => i && String(i.sku ?? '').trim().toLowerCase() === key);
    const others = item && Array.isArray(item.openingLots) ? item.openingLots.filter(Boolean) : [];
    if (others.some(l => String(l.supplierId || '') === String(supplier.id))) return r50Refuse(res, 409, `Refused: part ${pn.v} already has an opening line for this supplier; edit that line instead; nothing was changed.`, `مرفوض: للصنف ${pn.v} سطر رصيد افتتاحي لهذا المورد بالفعل؛ عدّل ذلك السطر؛ لم يتغير شيء.`);
    const user = String(req.headers['x-user'] || 'System');
    const now = new Date().toISOString();
    let lotId = `obl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    while (r50Find(db, lotId)) lotId = `obl_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const notes = [];
    const created = !item;
    let before = 0;
    if (created) {
        let id = `inventory_${Date.now()}`; let k = 0; const base = id;
        while (db.inventory.some(x => x && x.id === id)) id = `${base}_${++k}`;
        item = { id, sku: pn.v, description: ds.v, category: 'Mechanical', quantityInStock: 0, quantityReserved: 0, unit: un.v || 'pcs', lastCost: co.n, sellingPrice: pr.n, logs: [createAuditLog('Entity registered (inventory opening balance)', undefined, user)] };
        db.inventory.push(item);
    } else {
        before = r50OnHand(item);
        if (!(Number(item.lastCost) > 0)) { item.lastCost = co.n; notes.push(`cost set to ${co.n} (the part had no cost)`); }
        else if (Number(item.lastCost) !== co.n) notes.push(`the part keeps its cost ${Number(item.lastCost)}; the opening cost ${co.n} is kept on the opening line`);
        if (!(Number(item.sellingPrice) > 0)) { item.sellingPrice = pr.n; notes.push(`price set to ${pr.n}`); }
        else if (Number(item.sellingPrice) !== pr.n) notes.push(`the part keeps its price ${Number(item.sellingPrice)}; the opening price ${pr.n} is kept on the opening line`);
        if (!Array.isArray(item.logs)) item.logs = [];
    }
    receiveLot(item, supplier, qt.n); // starts from the stored figure, also below zero
    const lot = { id: lotId, supplierId: supplier.id, supplierName: supplier.name, partNumber: pn.v, description: ds.v, cost: co.n, price: pr.n, quantity: qt.n, unit: un.v || item.unit || 'pcs', user, date: now, createdPart: created };
    const base = Number(item.openingBaseline);
    item.openingBaseline = others.length && Number.isFinite(base) ? base + qt.n : r50OnHand(item);
    item.openingLots = [...others, lot];
    item.logs.push(createAuditLog(`Inventory opening balance: +${qt.n} ${lot.unit} of ${pn.v} from ${supplier.name} at cost ${co.n}, price ${pr.n} (on hand ${before} -> ${r50OnHand(item)})${notes.length ? '; ' + notes.join('; ') : ''}`, 'OPENING_STOCK', user));
    if (!writeDb(db, getDbPath(req))) return res.status(503).json({ error: 'Refused: the database is read-only, nothing was saved', errorAr: 'مرفوض: قاعدة البيانات للقراءة فقط، لم يُحفظ شيء.' });
    console.log(`[R50] opening line ${lotId} ${pn.v} +${qt.n} by ${user}`);
    res.status(201).json({ ok: true, createdPart: created, notes, line: r50View(db, item, lot), item });
});
app.put('/api/v1/inventory/opening-balance/:lineId', (req, res) => {
    const db = getDb(req);
    if (!r50WriteGate(req, res, db)) return;
    const f = r50Find(db, String(req.params.lineId || ''));
    if (!f) return r50Refuse(res, 404, 'Refused: opening line not found; nothing was changed.', 'مرفوض: سطر الرصيد الافتتاحي غير موجود؛ لم يتغير شيء.');
    const { item, lot } = f;
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    if (b.partNumber !== undefined && String(b.partNumber).trim().toLowerCase() !== String(lot.partNumber).trim().toLowerCase()) return r50Refuse(res, 400, 'Refused: the part number of an opening line is not changed; remove the line and add the right part; nothing was changed.', 'مرفوض: لا يتغير رقم الصنف في سطر الرصيد الافتتاحي؛ احذف السطر وأضف الصنف الصحيح؛ لم يتغير شيء.');
    const why = r50InUse(db, item);
    if (why) return r50Refuse(res, 409, `Refused: the opening line of ${lot.partNumber} can no longer be changed: ${why}; nothing was changed.`, `مرفوض: لا يمكن تعديل سطر الرصيد الافتتاحي للصنف ${lot.partNumber} بعد استخدام مخزونه؛ لم يتغير شيء.`);
    const next = { description: lot.description, cost: lot.cost, price: lot.price, quantity: lot.quantity };
    let any = false;
    if (b.description !== undefined) { const d = r50Text(b.description, 'part description', 300, true); if (d.error) return r50Refuse(res, 400, d.error, d.errorAr); next.description = d.v; any = true; }
    if (b.cost !== undefined) { const c = r50Num(b.cost, 'cost', false); if (c.error) return r50Refuse(res, 400, c.error, c.errorAr); next.cost = c.n; any = true; }
    if (b.price !== undefined) { const p = r50Num(b.price, 'price', false); if (p.error) return r50Refuse(res, 400, p.error, p.errorAr); next.price = p.n; any = true; }
    if (b.quantity !== undefined) { const q = r50Num(b.quantity, 'quantity', true); if (q.error) return r50Refuse(res, 400, q.error, q.errorAr); next.quantity = q.n; any = true; }
    let moveTo = null; // the new supplier, only when the request names another one than the line has
    if (b.supplierId !== undefined) {
        any = true;
        if (String(b.supplierId ?? '') !== String(lot.supplierId || '')) {
            const refusal = supplierRefusal(db.suppliers, b.supplierId);
            if (refusal) return res.status(400).json(refusal);
            moveTo = supplierRef(db.suppliers, b.supplierId);
            if (item.openingLots.some(l => l && l !== lot && String(l.supplierId || '') === String(moveTo.id))) return r50Refuse(res, 409, `Refused: part ${lot.partNumber} already has an opening line for this supplier; nothing was changed.`, `مرفوض: للصنف ${lot.partNumber} سطر رصيد افتتاحي لهذا المورد بالفعل؛ لم يتغير شيء.`);
        }
    }
    if (!any) return r50Refuse(res, 400, 'Refused: nothing to change (description, cost, price, quantity or supplier); nothing was changed.', 'مرفوض: لا يوجد ما يتغير (الوصف أو التكلفة أو السعر أو الكمية أو المورد)؛ لم يتغير شيء.');
    const before = r50OnHand(item);
    const diff = next.quantity - lot.quantity;
    if (diff > 0 && !moveTo && !lot.supplierId) return r50Refuse(res, 400, 'Refused: choose the supplier (supplierId) to raise the quantity of this line; nothing was changed.', 'مرفوض: اختر المورد لزيادة كمية هذا السطر؛ لم يتغير شيء.');
    if (diff < 0 && before + diff < 0) return r50Refuse(res, 409, `Refused: on hand would go below zero (${before + diff}); nothing was changed.`, `مرفوض: سيصبح المخزون أقل من صفر (${before + diff})؛ لم يتغير شيء.`);
    const fromId = lot.supplierId || null;
    const leaving = moveTo ? Number(lot.quantity) || 0 : Math.max(0, -diff); // units that leave the line's supplier's lot
    if (leaving > 0 && lotQuantity(item, fromId) < leaving) return r50Refuse(res, 409, `Refused: the supplier's lot of ${lot.partNumber} no longer holds ${leaving} units; nothing was changed.`, `مرفوض: لم تعد كمية هذا المورد من الصنف ${lot.partNumber} تحتوي على ${leaving} وحدة؛ لم يتغير شيء.`);
    const user = String(req.headers['x-user'] || 'System');
    const old = { description: lot.description, cost: lot.cost, price: lot.price, quantity: lot.quantity };
    const keeper = moveTo || (lot.supplierId ? supplierRef(db.suppliers, lot.supplierId) || { id: lot.supplierId, name: lot.supplierName } : null);
    if (leaving > 0) takeLots(item, leaving, fromId);
    const arriving = moveTo ? next.quantity : Math.max(0, diff);
    if (arriving > 0) receiveLot(item, keeper, arriving);
    if (moveTo) { old.supplierName = lot.supplierName || ''; next.supplierName = moveTo.name; next.supplierId = moveTo.id; }
    const after = r50OnHand(item);
    // a part the opening created follows its line; a part that existed before keeps its own description / cost / price
    if (lot.createdPart) { item.description = next.description; item.lastCost = next.cost; item.sellingPrice = next.price; }
    Object.assign(lot, next, { editedBy: user, editedAt: new Date().toISOString(), edits: (Number(lot.edits) || 0) + 1 });
    const base = Number(item.openingBaseline);
    item.openingBaseline = item.openingLots.filter(Boolean).length > 1 && Number.isFinite(base) ? base + diff : after;
    if (!Array.isArray(item.logs)) item.logs = [];
    item.logs.push(createAuditLog(`Inventory opening line of ${lot.partNumber} changed: ${Object.keys(old).filter(k => old[k] !== next[k]).map(k => `${k} ${old[k]} -> ${next[k]}`).join(', ') || 'no change'} (on hand ${before} -> ${after})`, 'OPENING_STOCK', user));
    if (!writeDb(db, getDbPath(req))) return res.status(503).json({ error: 'Refused: the database is read-only, nothing was saved', errorAr: 'مرفوض: قاعدة البيانات للقراءة فقط، لم يُحفظ شيء.' });
    res.json({ ok: true, line: r50View(db, item, lot), item });
});
app.delete('/api/v1/inventory/opening-balance/:lineId', (req, res) => {
    const db = getDb(req);
    if (!r50WriteGate(req, res, db)) return;
    const f = r50Find(db, String(req.params.lineId || ''));
    if (!f) return r50Refuse(res, 404, 'Refused: opening line not found; nothing was changed.', 'مرفوض: سطر الرصيد الافتتاحي غير موجود؛ لم يتغير شيء.');
    const { item, lot } = f;
    const why = r50InUse(db, item);
    if (why) return r50Refuse(res, 409, `Refused: the opening line of ${lot.partNumber} can no longer be removed: ${why}; nothing was changed.`, `مرفوض: لا يمكن حذف سطر الرصيد الافتتاحي للصنف ${lot.partNumber} بعد استخدام مخزونه؛ لم يتغير شيء.`);
    const before = r50OnHand(item);
    const after = before - (Number(lot.quantity) || 0);
    if (after < 0) return r50Refuse(res, 409, `Refused: on hand would go below zero (${after}); nothing was changed.`, `مرفوض: سيصبح المخزون أقل من صفر (${after})؛ لم يتغير شيء.`);
    const fromId = lot.supplierId || null;
    if (lotQuantity(item, fromId) < (Number(lot.quantity) || 0)) return r50Refuse(res, 409, `Refused: the supplier's lot of ${lot.partNumber} no longer holds ${lot.quantity} units; nothing was changed.`, `مرفوض: لم تعد كمية هذا المورد من الصنف ${lot.partNumber} تحتوي على ${lot.quantity} وحدة؛ لم يتغير شيء.`);
    const user = String(req.headers['x-user'] || 'System');
    takeLots(item, Number(lot.quantity) || 0, fromId);
    item.openingLots = item.openingLots.filter(l => l && l.id !== lot.id);
    const base = Number(item.openingBaseline);
    if (item.openingLots.length && Number.isFinite(base)) item.openingBaseline = base - (Number(lot.quantity) || 0);
    else delete item.openingBaseline;
    // the row stays (its log keeps the audit trail); a row the opening created keeps on hand 0
    if (!Array.isArray(item.logs)) item.logs = [];
    item.logs.push(createAuditLog(`Inventory opening line of ${lot.partNumber} removed: -${lot.quantity} (on hand ${before} -> ${after}); line was entered by ${lot.user} on ${lot.date}`, 'OPENING_STOCK', user));
    if (!writeDb(db, getDbPath(req))) return res.status(503).json({ error: 'Refused: the database is read-only, nothing was saved', errorAr: 'مرفوض: قاعدة البيانات للقراءة فقط، لم يُحفظ شيء.' });
    res.json({ ok: true, removed: lot.id, item });
});
// Opening entries are written only by the two-step flow above and never edited afterwards (audit trail).
// ==== END r12 ====
