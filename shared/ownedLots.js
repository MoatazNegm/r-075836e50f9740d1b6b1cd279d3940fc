// STAND-IN, do not edit: a short version of a library that is written elsewhere, so that this part runs alone.
const FIELDS = ['takenSupplierLots', 'supplierLots'];
// removes both server-owned fields from one record (not from its lines or parts)
export function dropClientLots(record) { FIELDS.forEach(f => { delete record[f]; }); }
// lines and their parts: drops what the client sent and puts the stored values back; with [] as the first argument
// nothing is stored, so it only drops. Skips lists that are not lists and parts that are not objects.
export function keepStoredLots(oldLines, newLines) {
    const put = (t, s) => { dropClientLots(t); FIELDS.forEach(f => { if (s && s[f] !== undefined) t[f] = JSON.parse(JSON.stringify(s[f])); }); };
    const isObj = (o) => o && typeof o === 'object', list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
    list(newLines).forEach(line => {
        const old = line.id ? list(oldLines).find(o => o.id === line.id) : null;
        put(line, old);
        list(line.components).forEach(p => put(p, p.id && old ? list(old.components).find(o => o.id === p.id) : null));
    });
}
