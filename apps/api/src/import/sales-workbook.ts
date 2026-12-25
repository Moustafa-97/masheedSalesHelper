/**
 * Reads the 2026 sales workbook (sheets: العملاء, الاوردارات, التحصيلات, أعتمادات اسعار) and turns it
 * into a plan: clients, their orders (grouped by order number), payments and approved prices, with
 * every product resolved to a catalogue item (by its ERP name) or to a manual item to create.
 * No database access here; `import-2026.ts` writes the plan.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { Unit } from '../products/product.entities.js';

/* ---------- Plan types ---------- */

/** A catalogue item: found by ERP name, or created by hand when the catalogue doesn't have it. */
export interface ItemRef {
  /** Key used to share one variant between lines. */
  key: string;
  erpName: string | null;
  /** Used when `erpName` is null, or not found in the catalogue. */
  manual: {
    brand: string;
    product: string;
    spec: string;
    unit: Unit;
    category: string;
  };
}

export interface PlanLine {
  description: string;
  item: ItemRef;
  unit: Unit;
  qty: number;
  unitPrice: number;
  /** Total incl. VAT as in the sheet, to compare. */
  sheetTotal: number;
  invoiceNo: string | null;
}

export type PlanStatus = 'IN_TRANSIT' | 'DELIVERED' | 'INVOICED';

export interface PlanOrder {
  number: string;
  clientKey: string;
  date: string;
  project: string | null;
  status: PlanStatus;
  deliveryDate: string;
  notes: string | null;
  lines: PlanLine[];
  invoices: { number: string; date: string; amount: number }[];
}

export interface PlanClient {
  key: string;
  name: string;
  code: string | null;
  city: string | null;
  email: string | null;
  paymentTermsDays: number;
  creditLimit: number;
  openingBalance: number;
  /** CURRENT BALANCE in the sheet, to verify the import. */
  sheetBalance: number | null;
  startDate: string | null;
  notes: string | null;
  guarantee: { type: 'EPN' | 'CHEQUE'; text: string } | null;
}

export interface PlanPayment {
  clientKey: string;
  amount: number;
  date: string;
  notes: string | null;
}

export interface PlanPriceApproval {
  clientKey: string;
  date: string | null;
  lines: {
    description: string;
    item: ItemRef;
    unit: Unit;
    unitPrice: number;
  }[];
}

export interface Plan {
  clients: PlanClient[];
  orders: PlanOrder[];
  payments: PlanPayment[];
  priceApprovals: PlanPriceApproval[];
  /** Rows not imported, with the reason (shown before importing). */
  skipped: string[];
  /** Things that couldn't be read; the import refuses to run while there are any. */
  errors: string[];
}

/* ---------- Cell helpers ---------- */

type Cell = ExcelJS.CellValue;

const raw = (v: Cell): unknown => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return raw((v as { result: Cell }).result);
    if ('richText' in v)
      return (v as { richText: { text: string }[] }).richText
        .map((r) => r.text)
        .join('');
    if ('text' in v) return (v as { text: string }).text;
  }
  return v;
};

/** Text without invisible characters and extra spaces; null when empty. */
export const text = (v: Cell): string | null => {
  const r = raw(v);
  if (r === null || r === undefined) return null;
  const s = (r instanceof Date ? r.toISOString().slice(0, 10) : String(r))
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s || null;
};

const num = (v: Cell): number | null => {
  const r = raw(v);
  if (typeof r === 'number') return r;
  if (typeof r === 'string' && r.trim() && !Number.isNaN(Number(r)))
    return Number(r);
  return null;
};

const bool = (v: Cell) =>
  raw(v) === true || /^(true|yes|1)$/i.test(String(raw(v) ?? ''));

const iso = (d: Date) => d.toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "16/2/2026" (day first) -> "2026-02-16". */
const dayFirst = (s: string): string | null => {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

export const dateOf = (v: Cell): string | null => {
  const r = raw(v);
  if (r instanceof Date) return iso(r);
  return typeof r === 'string' ? dayFirst(r.trim()) : null;
};

/**
 * Delivery dates typed as d/m that Excel read as m/d (8 Feb ordered, "2026-09-02" delivered): when
 * swapping day and month gives a date on or after the order and closer to it, the swap is right.
 */
export function deliveryDate(v: Cell, orderDate: string): string | null {
  const r = raw(v);
  if (typeof r === 'string') return dayFirst(r.trim());
  if (!(r instanceof Date)) return null;
  const asRead = iso(r);
  const [y, m, d] = asRead.split('-').map(Number);
  if (d > 12) return asRead;
  const swapped = `${y}-${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}`;
  const gap = (x: string) => Date.parse(x) - Date.parse(orderDate);
  const ok = (x: string) => gap(x) >= 0;
  if (ok(swapped) && (!ok(asRead) || gap(swapped) < gap(asRead)))
    return swapped;
  return asRead;
}

/** Header name -> column number, case and spaces ignored. */
function headers(ws: ExcelJS.Worksheet, row = 1) {
  const map = new Map<string, number>();
  ws.getRow(row).eachCell((cell, col) => {
    const t = text(cell.value);
    if (t) map.set(t.toLowerCase(), col);
  });
  return map;
}

function sheet(wb: ExcelJS.Workbook, name: string) {
  const ws = wb.getWorksheet(name);
  if (!ws) throw new Error(`The workbook has no sheet named "${name}"`);
  return ws;
}

export const clientKey = (name: string) =>
  name.toLowerCase().replace(/\s+/g, ' ').trim();

/* ---------- Products ---------- */

const STEEL_BRANDS: Record<
  string,
  { brand: string; erp: (g: number, d: number) => string }
> = {
  rajhi: {
    brand: 'Rajhi Steel',
    erp: (g, d) => `Rajhi, Steel Rebar, Grade ${g}, D:${d}mm, L:12 M`,
  },
  watani: {
    brand: 'Watani Steel',
    erp: (g, d) => `Watani, Steel Rebar, Grade ${g}, D:${d}mm, L:12 M`,
  },
  itifaq: {
    brand: 'Itfaq',
    erp: (g, d) => `Itfaq, Steel Rebar, Grade ${g}, D:${d}mm , L:12 M`,
  },
  sabic: {
    brand: 'Hadeed (Sabic)',
    erp: (g, d) =>
      g === 40 && d === 8
        ? 'Hadeed (Sabic), Steel Rebar, Grade 40, D:08mm, L:06 M'
        : d <= 8
          ? `Sabic, Steel Rebar, Grade ${g}, D:${d}mm, L:12 M`
          : `Hadeed (Sabic), Steel Rebar, Grade ${g}, D:${d}mm, L:12 M`,
  },
};

const manual = (
  brand: string,
  product: string,
  spec: string,
  unit: Unit,
  category: string,
  erpName: string | null = null,
): ItemRef => ({
  key: erpName ?? `${brand}|${product}|${spec}`,
  erpName,
  manual: { brand, product, spec, unit, category },
});

const erp = (
  erpName: string,
  brand: string,
  product: string,
  unit: Unit,
  category: string,
) => manual(brand, product, '', unit, category, erpName);

/** Cement and other named items: sheet product (lower case, "_" as space) -> catalogue item. */
const NAMED: Record<string, () => ItemRef> = {
  'yamama opc': () =>
    erp('Yamama Cement - OPC', 'Yamama Cement', 'OPC', Unit.BAG, 'Grey Cement'),
  'yamama src': () =>
    erp('Yamama Cement - SRC', 'Yamama Cement', 'SRC', Unit.BAG, 'Grey Cement'),
  'yamama lpc': () =>
    manual('Yamama Cement', 'LPC', '', Unit.BAG, 'Grey Cement'),
  'riyadh opc': () =>
    erp('Riyadh Cement - OPC', 'Riyadh Cement', 'OPC', Unit.BAG, 'Grey Cement'),
  'riyadh src': () =>
    erp('Riyadh Cement - SRC', 'Riyadh Cement', 'SRC', Unit.BAG, 'Grey Cement'),
  'riyadh white cem i': () =>
    erp(
      'Riyadh Cement - White Cement CEM 1',
      'Riyadh Cement',
      'White Cement CEM 1',
      Unit.BAG,
      'White Cement',
    ),
  'riyadh lpc': () =>
    manual('Riyadh Cement', 'LPC', '', Unit.BAG, 'Grey Cement'),
  'الرياض lpc': () =>
    manual('Riyadh Cement', 'LPC', '', Unit.BAG, 'Grey Cement'),
  'riyadh lpc p': () =>
    manual('Riyadh Cement', 'LPC', 'P', Unit.BAG, 'Grey Cement'),
  'riyadh lpc xp': () =>
    manual('Riyadh Cement', 'LPC', 'XP', Unit.BAG, 'Grey Cement'),
  'riyadh opc p': () =>
    manual('Riyadh Cement', 'OPC', 'P', Unit.BAG, 'Grey Cement'),
  'riyadh opc xp': () =>
    manual('Riyadh Cement', 'OPC', 'XP', Unit.BAG, 'Grey Cement'),
  'yanboa opc': () =>
    erp('Yanbu Cement- OPC', 'Yanbu Cement', 'OPC', Unit.BAG, 'Grey Cement'),
  'الشرقية احمر': () =>
    erp(
      'Eastern Cement - OPC',
      'Eastern Cement',
      'OPC',
      Unit.BAG,
      'Grey Cement',
    ),
  'الشرقية اخضر': () =>
    erp(
      'Eastern Cement - Finishing Cement',
      'Eastern Cement',
      'Finishing Cement',
      Unit.BAG,
      'Grey Cement',
    ),
  'red sand': () =>
    erp('Red Sand', 'Generic', 'Red Sand', Unit.TRAILER, 'Sand and Aggregates'),
  'white sand': () =>
    erp(
      'White Sand',
      'Generic',
      'White Sand',
      Unit.TRAILER,
      'Sand and Aggregates',
    ),
  'cement tiles seifco': () =>
    manual('Siefco', 'Cement Tiles', '', Unit.M2, 'Precasting'),
  'wire 22 6kg': () =>
    erp(
      'Galvanized Iron Wire 6 kg - 22 Gauge',
      'Rajhi Steel',
      'Galvanized Iron Wire 6 kg - 22 Gauge',
      Unit.PIECE,
      'Steel',
    ),
};

/** One sand trailer is 18 m³: the sheet records sand per m³ ("M2"), the app per trailer. */
export const TRAILER_M3 = 18;

export function resolveItem(
  product: string,
  provider: string | null,
): ItemRef | null {
  const p = product
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const steel = p.match(/^steel (\d+)\s*mm(?: g(\d+))?$/);
  if (steel) {
    const brand = STEEL_BRANDS[(provider ?? '').toLowerCase().trim()];
    if (!brand) return null;
    const d = Number(steel[1]);
    const g = steel[2] ? Number(steel[2]) : 60;
    return manual(
      brand.brand,
      `Rebar G${g} · ${d}mm · 12m`,
      '',
      Unit.TON,
      'Steel',
      brand.erp(g, d),
    );
  }
  const mixed = p.match(/^steel ([\d][\d\s-]*[\d])$/);
  if (mixed) {
    const brand = STEEL_BRANDS[(provider ?? '').toLowerCase().trim()];
    if (!brand) return null;
    return manual(
      brand.brand,
      'Rebar G60 · mixed sizes',
      mixed[1].replace(/\s+/g, '-').replace(/-+/g, '-'),
      Unit.TON,
      'Steel',
    );
  }
  return NAMED[p]?.() ?? null;
}

/** The line's unit, and the factors that turn the sheet's quantity and price into it. */
function lineUnit(
  sheetUnit: string | null,
  item: ItemRef,
): { unit: Unit; qtyFactor: number } {
  if (item.manual.unit === Unit.TRAILER)
    return { unit: Unit.TRAILER, qtyFactor: 1 / TRAILER_M3 };
  const u = (sheetUnit ?? '').toLowerCase();
  if (u === 'ton') return { unit: Unit.TON, qtyFactor: 1 };
  if (u === 'bag') return { unit: Unit.BAG, qtyFactor: 1 };
  if (u === 'pcs') return { unit: Unit.PIECE, qtyFactor: 1 };
  if (u === 'm2') return { unit: Unit.M2, qtyFactor: 1 };
  return { unit: item.manual.unit, qtyFactor: 1 };
}

/** "Steel 12mm" from Sabic -> "Sabic · Steel 12mm", so the line shows who supplied it. */
const withProvider = (product: string, provider: string | null) =>
  provider &&
  provider !== '-' &&
  !product.toLowerCase().includes(provider.toLowerCase())
    ? `${provider.charAt(0).toUpperCase()}${provider.slice(1)} · ${product}`
    : product;

/* ---------- Reading ---------- */

const NOT_AN_INVOICE = /^(done|paid|-)$/i;

/**
 * Table filters (a column filtered to "this quarter", say) only change what Excel shows, and the
 * Excel reader can't parse some of them, so they are removed before reading. Hidden rows stay marked.
 */
async function withoutTableFilters(buffer: Buffer | ArrayBuffer) {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files).filter((n) =>
    /^xl\/tables\/[^/]+\.xml$/.test(n),
  )) {
    const xml = await zip.file(name)!.async('string');
    zip.file(
      name,
      xml.replace(
        /<filterColumn\b[^>]*\/>|<filterColumn\b[\s\S]*?<\/filterColumn>/g,
        '',
      ),
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function readSalesWorkbook(
  buffer: Buffer | ArrayBuffer,
): Promise<Plan> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(
    (await withoutTableFilters(buffer)) as unknown as ArrayBuffer,
  );
  const plan: Plan = {
    clients: [],
    orders: [],
    payments: [],
    priceApprovals: [],
    skipped: [],
    errors: [],
  };

  /* Clients */
  const cs = sheet(wb, 'العملاء');
  const ch = headers(cs);
  const c = (row: ExcelJS.Row, name: string) =>
    row.getCell(ch.get(name.toLowerCase()) ?? 999).value;
  for (const col of [
    'company',
    'code',
    'address',
    'email',
    'initial balance',
    'current balance',
    'limit',
    'payemtn terms',
    'guarantee',
  ]) {
    if (!ch.has(col))
      plan.errors.push(`Clients sheet: missing column "${col}"`);
  }
  const byKey = new Map<string, PlanClient>();
  cs.eachRow((row, i) => {
    if (i === 1) return;
    const name = text(c(row, 'company'));
    if (!name) return;
    if (row.hidden) {
      plan.skipped.push(`Client ${name}: hidden row in the clients sheet`);
      return;
    }
    const emails = (text(c(row, 'email')) ?? '')
      .split(/\s*\/\/\s*/)
      .filter(Boolean);
    const terms = c(row, 'payemtn terms');
    const termsDays = num(terms) ?? 0;
    const guaranteeText = text(c(row, 'guarantee'));
    const g = (guaranteeText ?? '').toLowerCase();
    const guarantee: PlanClient['guarantee'] = /epn|promiss/.test(g)
      ? { type: 'EPN', text: guaranteeText! }
      : /cheque/.test(g)
        ? { type: 'CHEQUE', text: guaranteeText! }
        : null;
    const notes = [
      guaranteeText && `Guarantee (2026 sheet): ${guaranteeText}`,
      text(c(row, 'last balance confirmation')) &&
        `Last balance confirmation: ${text(c(row, 'last balance confirmation'))}`,
      num(c(row, 'balance confirmation balance')) !== null &&
        `Balance on that confirmation: ${num(c(row, 'balance confirmation balance'))!.toFixed(2)}`,
      text(c(row, 'note')) &&
        `Note${text(c(row, 'note date')) ? ` (${text(c(row, 'note date'))})` : ''}: ${text(c(row, 'note'))}`,
      emails.length > 1 && `Other emails: ${emails.slice(1).join(', ')}`,
    ].filter(Boolean);
    const client: PlanClient = {
      key: clientKey(name),
      name,
      code: text(c(row, 'code')),
      city: text(c(row, 'address')),
      email: emails[0] ?? null,
      paymentTermsDays: termsDays,
      creditLimit: num(c(row, 'limit')) ?? 0,
      openingBalance: round2(num(c(row, 'initial balance')) ?? 0),
      sheetBalance: num(c(row, 'current balance')),
      startDate: dateOf(c(row, 'date')),
      notes: notes.length ? notes.join('\n') : null,
      guarantee,
    };
    if (byKey.has(client.key))
      plan.errors.push(`Clients sheet: "${name}" appears twice`);
    byKey.set(client.key, client);
    plan.clients.push(client);
  });
  const clientOf = (name: string | null, where: string) => {
    const k = name ? clientKey(name) : '';
    if (!byKey.has(k)) {
      plan.errors.push(
        `${where}: client "${name}" is not in the clients sheet`,
      );
      return null;
    }
    return k;
  };

  /* Orders */
  const os = sheet(wb, 'الاوردارات');
  const oh = headers(os);
  const o = (row: ExcelJS.Row, name: string) =>
    row.getCell(oh.get(name.toLowerCase()) ?? 999).value;
  for (const col of [
    'client',
    'date',
    'order number',
    'product',
    'provider',
    'unit price ex. vat',
    'quantity',
    'unit',
    'total inc. vat',
  ]) {
    if (!oh.has(col)) plan.errors.push(`Orders sheet: missing column "${col}"`);
  }
  interface Row {
    row: number;
    client: string;
    date: string;
    address: string | null;
    project: string | null;
    line: PlanLine;
    po: string | null;
    delivery: string | null;
    dn: boolean;
    invoiceText: string | null;
    notes: string[];
  }
  const groups = new Map<string, Row[]>();
  os.eachRow((row, i) => {
    if (i === 1) return;
    const clientName = text(o(row, 'client'));
    if (!clientName) return;
    const number = text(o(row, 'order number'));
    const date = dateOf(o(row, 'date'));
    const product = text(o(row, 'product'));
    const qty = num(o(row, 'quantity')) ?? 0;
    const price = num(o(row, 'unit price ex. vat'));
    const where = `Orders row ${i}`;
    const key = clientOf(clientName, where);
    if (!key) return;
    if (!number || !date || !product) {
      plan.errors.push(`${where}: missing order number, date or product`);
      return;
    }
    if (qty <= 0) {
      plan.skipped.push(
        `${where} (${clientName} ${number}, ${product}): quantity 0 (cancelled)`,
      );
      return;
    }
    if (price === null) {
      plan.errors.push(`${where}: missing unit price`);
      return;
    }
    const item = resolveItem(product, text(o(row, 'provider')));
    if (!item) {
      plan.errors.push(
        `${where}: unknown product "${product}" (${text(o(row, 'provider')) ?? 'no provider'})`,
      );
      return;
    }
    const { unit, qtyFactor } = lineUnit(text(o(row, 'unit')), item);
    const invoiceText = text(o(row, 'invoice no'));
    // "System price" and its cash back only mean something when the system price is filled in.
    const systemPrice = num(o(row, 'system price ex vat'));
    const cashBack = num(o(row, 'cash back inc. vat'));
    const cn = text(o(row, 'amount'));
    const notes = [
      text(o(row, 'note')),
      text(o(row, 'note2')),
      systemPrice !== null
        ? `${product}: system price ${round2(systemPrice)}, cash back ${round2(cashBack ?? 0)} incl. VAT${cn ? ` (${cn})` : ''}`
        : null,
    ].filter((n): n is string => !!n);
    const r: Row = {
      row: i,
      client: key,
      date,
      address: text(o(row, 'delivery address')),
      project: text(o(row, 'project name')),
      po: text(o(row, 'po no')),
      delivery: deliveryDate(o(row, 'delivery date'), date),
      dn: bool(o(row, 'delivery note')),
      invoiceText,
      notes,
      line: {
        description: withProvider(product, text(o(row, 'provider'))),
        item,
        unit,
        qty: Math.round(qty * qtyFactor * 1000) / 1000,
        unitPrice: round2(price / qtyFactor),
        sheetTotal: num(o(row, 'total inc. vat')) ?? 0,
        invoiceNo:
          invoiceText && !NOT_AN_INVOICE.test(invoiceText) ? invoiceText : null,
      },
    };
    const list = groups.get(number) ?? [];
    if (list.length && list[0].client !== key) {
      plan.errors.push(
        `${where}: order ${number} is also used for another client (row ${list[0].row})`,
      );
      return;
    }
    if (number.length > 40)
      plan.errors.push(`${where}: order number longer than 40 characters`);
    list.push(r);
    groups.set(number, list);
  });

  for (const [number, rows] of groups) {
    const date = rows.map((r) => r.date).sort()[0];
    const lines = rows.map((r) => r.line);
    const invoiced = lines.filter((l) => l.invoiceNo);
    const delivered = rows.some(
      (r) =>
        r.dn ||
        r.delivery ||
        (r.invoiceText && NOT_AN_INVOICE.test(r.invoiceText)),
    );
    const status: PlanStatus = invoiced.length
      ? 'INVOICED'
      : delivered
        ? 'DELIVERED'
        : 'IN_TRANSIT';
    const deliveryDates = rows
      .map((r) => r.delivery)
      .filter((d): d is string => !!d)
      .sort();
    const deliveryDay = deliveryDates.at(-1) ?? date;
    const uniq = (xs: (string | null)[]) => [
      ...new Set(xs.filter((x): x is string => !!x)),
    ];
    const projects = uniq(rows.map((r) => r.project));
    const notes = [
      uniq(rows.map((r) => r.address)).length
        ? `Delivery address: ${uniq(rows.map((r) => r.address)).join(' / ')}`
        : null,
      uniq(rows.map((r) => r.po)).length
        ? `PO: ${uniq(rows.map((r) => r.po)).join(' / ')}`
        : null,
      projects.length > 1 ? `Projects: ${projects.join(' / ')}` : null,
      rows.some((r) => r.invoiceText && NOT_AN_INVOICE.test(r.invoiceText))
        ? `Invoice: ${uniq(rows.map((r) => (r.invoiceText && NOT_AN_INVOICE.test(r.invoiceText) ? r.invoiceText : null))).join(' / ')}`
        : null,
      ...uniq(rows.flatMap((r) => r.notes)),
    ].filter(Boolean);
    const invoices = uniq(invoiced.map((l) => l.invoiceNo)).map((no) => ({
      number: no.slice(0, 60),
      date: deliveryDay,
      amount: round2(
        invoiced
          .filter((l) => l.invoiceNo === no)
          .reduce((s, l) => s + l.sheetTotal, 0),
      ),
    }));
    plan.orders.push({
      number,
      clientKey: rows[0].client,
      date,
      project: projects[0] ?? null,
      status,
      deliveryDate: deliveryDay,
      notes: notes.length ? notes.join('\n') : null,
      lines,
      invoices,
    });
  }
  plan.orders.sort(
    (a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number),
  );

  /* Payments */
  const ps = sheet(wb, 'التحصيلات');
  const ph = headers(ps);
  const p = (row: ExcelJS.Row, name: string) =>
    row.getCell(ph.get(name) ?? 999).value;
  ps.eachRow((row, i) => {
    if (i === 1) return;
    const name = text(p(row, 'العميل'));
    if (!name) return;
    const key = clientOf(name, `Payments row ${i}`);
    const amount = num(p(row, 'قيمة'));
    const date = dateOf(p(row, 'تاريخ'));
    if (!key) return;
    if (!amount || !date) {
      plan.errors.push(`Payments row ${i}: missing amount or date`);
      return;
    }
    plan.payments.push({
      clientKey: key,
      amount: round2(amount),
      date,
      notes: text(p(row, 'notes')),
    });
  });

  /* Approved prices */
  const as = wb.getWorksheet('أعتمادات اسعار');
  if (as) {
    const ah = headers(as);
    const a = (row: ExcelJS.Row, name: string) =>
      row.getCell(ah.get(name) ?? 999).value;
    const approvals = new Map<string, PlanPriceApproval>();
    as.eachRow((row, i) => {
      if (i === 1) return;
      const name = text(a(row, 'client'));
      const product = text(a(row, 'product'));
      if (!name || !product) return;
      const key = clientOf(name, `Approved prices row ${i}`);
      const price = num(a(row, 'price ex vat'));
      if (!key) return;
      const item = resolveItem(product, text(a(row, 'provider')));
      if (!item || price === null) {
        plan.errors.push(
          `Approved prices row ${i}: unknown product "${product}" or missing price`,
        );
        return;
      }
      const { unit, qtyFactor } = lineUnit(null, item);
      const date = dateOf(a(row, 'date'));
      const k = `${key}|${date}`;
      const approval = approvals.get(k) ?? { clientKey: key, date, lines: [] };
      approval.lines.push({
        description: product,
        item,
        unit,
        unitPrice: round2(price / qtyFactor),
      });
      approvals.set(k, approval);
    });
    plan.priceApprovals = [...approvals.values()];
  }

  return plan;
}

/** Totals of an order as the app computes them (subtotal and VAT rounded separately). */
export function appOrderTotal(
  lines: { qty: number; unitPrice: number }[],
  vatRate = 15,
) {
  const subtotal = round2(lines.reduce((s, l) => s + l.qty * l.unitPrice, 0));
  return round2(subtotal + round2((subtotal * vatRate) / 100));
}
