import ExcelJS from 'exceljs';
import { Unit } from '../products/product.entities.js';
import {
  appOrderTotal,
  deliveryDate,
  readSalesWorkbook,
  resolveItem,
} from './sales-workbook.js';

async function workbook() {
  const wb = new ExcelJS.Workbook();
  const clients = wb.addWorksheet('العملاء');
  clients.addRow([
    'Date',
    'CODE',
    'COMPANY',
    'ADDRESS',
    'EMAIL',
    'PASSWORD',
    'INITIAL BALANCE',
    'CURRENT BALANCE',
    'LAST PAYMENT VALUE',
    'LIMIT',
    'PAYEMTN TERMS',
    'GUARANTEE',
    'LAST BALANCE CONFIRMATION',
    'BALANCE CONFIRMATION BALANCE',
    'NOTE',
    'NOTE DATE',
  ]);
  clients.addRow([
    new Date('2026-02-01'),
    'DEB-1',
    'ACME',
    'RIYADH',
    'a@acme.com // b@acme.com',
    'secret',
    1000,
    0,
    0,
    50000,
    60,
    'EPN',
    'July',
    null,
    'call him',
    '16/2/2026',
  ]);
  clients.addRow([
    new Date('2026-03-01'),
    null,
    'Cash Co',
    'RIYADH',
    null,
    null,
    0,
    0,
    0,
    0,
    'cash',
    null,
    null,
    null,
    null,
    null,
  ]);
  clients.addRow([
    new Date('2026-03-01'),
    'B2B-9',
    'Hidden',
    'RIYADH',
    null,
    null,
    0,
    0,
    0,
    0,
    60,
    null,
    null,
    null,
    null,
    null,
  ]).hidden = true;

  const orders = wb.addWorksheet('الاوردارات');
  orders.addRow([
    'Client',
    'Code',
    'Date',
    'Order number',
    'Delivery address',
    'Project Name',
    'Product',
    'Provider',
    'Product type',
    'Unit Price Ex. VAT',
    'Unit Price Inc. VAT',
    'Quantity',
    'Unit',
    'Total Ex. VAT',
    'Total Inc. VAT',
    'Invoice NO',
    'PO NO',
    'Bonus',
    'Delivery date',
    'Delivery note',
    'Inv. Issued',
    'note',
    'system price EX VAT',
    'cash back inc. VAT',
    'amount',
    'Note2',
  ]);
  orders.addRow([
    'ACME',
    'DEB-1',
    new Date('2026-02-08'),
    'SO/1',
    'Khobar',
    'School',
    'Steel 12mm',
    'Rajhi',
    'STEEL',
    2900,
    3335,
    10,
    'ton',
    29000,
    33350,
    'INV-1',
    'PO-7',
    0,
    new Date('2026-09-02'),
    true,
    true,
  ]);
  orders.addRow([
    'acme',
    'DEB-1',
    new Date('2026-02-08'),
    'SO/1',
    'Khobar',
    'school',
    'الشرقية_احمر',
    'Eastren',
    'CEMENT',
    12,
    13.8,
    560,
    'Bag',
    6720,
    7728,
    null,
    null,
    0,
    null,
    true,
    false,
  ]);
  orders.addRow([
    'ACME',
    'DEB-1',
    new Date('2026-03-01'),
    '\u2060SO/2',
    null,
    null,
    'Red sand',
    '-',
    'Sand',
    650 / 18,
    null,
    36,
    'M2',
    1300,
    1495,
    'done',
    null,
    0,
    '5/3/2026',
    false,
    true,
  ]);
  orders.addRow([
    'ACME',
    'DEB-1',
    new Date('2026-03-02'),
    'CAN/3',
    null,
    null,
    'Steel 10mm G60',
    'Sabic',
    'STEEL',
    2900,
    null,
    0,
    'ton',
    0,
    0,
  ]);
  orders.addRow([
    'ACME',
    'DEB-1',
    new Date('2026-12-20'),
    'SO/4',
    null,
    null,
    'Yamama LPC',
    'Yamama',
    'CEMENT',
    10,
    null,
    580,
    'Bag',
    5800,
    6670,
    null,
    null,
    0,
    null,
    false,
    false,
  ]);

  const pay = wb.addWorksheet('التحصيلات');
  pay.addRow(['العميل', 'قيمة', 'EX VAT', 'تاريخ', 'notes', 'Bonus']);
  pay.addRow(['ACME', 5000, null, new Date('2026-04-01'), 'steel', 0]);

  const prices = wb.addWorksheet('أعتمادات اسعار');
  prices.addRow([
    'client',
    'code',
    'product',
    'provider',
    'price ex vat',
    'date',
  ]);
  prices.addRow([
    'acme',
    'DEB-1',
    'Riyadh OPC P',
    'Riyadh',
    11.15,
    new Date('2026-11-01'),
  ]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('2026 sales workbook import', () => {
  it('reads clients, groups orders by number and resolves products', async () => {
    const plan = await readSalesWorkbook((await workbook()) as unknown as Buffer);
    expect(plan.errors).toEqual([]);

    expect(plan.clients.map((c) => c.name)).toEqual(['ACME', 'Cash Co']);
    const acme = plan.clients[0];
    expect(acme).toMatchObject({
      code: 'DEB-1',
      email: 'a@acme.com',
      paymentTermsDays: 60,
      creditLimit: 50000,
      openingBalance: 1000,
    });
    expect(acme.guarantee).toEqual({ type: 'EPN', text: 'EPN' });
    expect(acme.notes).toContain('Other emails: b@acme.com');
    expect(acme.notes).toContain('Note (16/2/2026): call him');
    expect(acme.notes).not.toContain('secret');
    expect(plan.clients[1].paymentTermsDays).toBe(0);
    expect(plan.skipped.some((s) => s.includes('Hidden'))).toBe(true);

    const [so1, so2, so4] = plan.orders;
    expect(so1.number).toBe('SO/1');
    expect(so1.lines).toHaveLength(2);
    expect(so1.lines[0]).toMatchObject({
      description: 'Rajhi · Steel 12mm',
      unit: Unit.TON,
      qty: 10,
      unitPrice: 2900,
    });
    expect(so1.lines[0].item.erpName).toBe(
      'Rajhi, Steel Rebar, Grade 60, D:12mm, L:12 M',
    );
    expect(so1.lines[1].item.erpName).toBe('Eastern Cement - OPC');
    expect(so1).toMatchObject({
      status: 'INVOICED',
      project: 'School',
      deliveryDate: '2026-02-09',
    });
    expect(so1.invoices).toEqual([
      { number: 'INV-1', date: '2026-02-09', amount: 33350 },
    ]);
    expect(so1.notes).toContain('PO: PO-7');

    // Sand per m³ in the sheet, per 18 m³ trailer in the app; "done" isn't an invoice number.
    expect(so2.number).toBe('SO/2');
    expect(so2.lines[0]).toMatchObject({
      unit: Unit.TRAILER,
      qty: 2,
      unitPrice: 650,
    });
    expect(so2).toMatchObject({
      status: 'DELIVERED',
      invoices: [],
      deliveryDate: '2026-03-05',
    });

    expect(so4.status).toBe('IN_TRANSIT');
    expect(so4.lines[0].item).toMatchObject({
      erpName: null,
      manual: { brand: 'Yamama Cement', product: 'LPC' },
    });
    expect(plan.skipped.some((s) => s.includes('CAN/3'))).toBe(true);

    expect(plan.payments).toEqual([
      { clientKey: 'acme', amount: 5000, date: '2026-04-01', notes: 'steel' },
    ]);
    expect(plan.priceApprovals).toHaveLength(1);
    expect(plan.priceApprovals[0].lines[0].item.manual).toMatchObject({
      product: 'OPC',
      spec: 'P',
    });

    // Opening 1000 + orders - payments, with the app's VAT rounding.
    const balance =
      1000 + plan.orders.reduce((s, o) => s + appOrderTotal(o.lines), 0) - 5000;
    expect(balance).toBeCloseTo(1000 + 33350 + 7728 + 1495 + 6670 - 5000, 2);
  });

  it('reports unknown products and clients instead of guessing', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await workbook()) as unknown as ArrayBuffer);
    wb.getWorksheet('الاوردارات')!.addRow([
      'ACME',
      null,
      new Date('2026-05-01'),
      'SO/9',
      null,
      null,
      'Gypsum board',
      'X',
      'BLOCK',
      5,
      null,
      10,
      'Pcs',
    ]);
    wb.getWorksheet('التحصيلات')!.addRow([
      'Nobody',
      100,
      null,
      new Date('2026-05-01'),
    ]);
    const plan = await readSalesWorkbook(
      Buffer.from(await wb.xlsx.writeBuffer()),
    );
    expect(plan.errors).toEqual([
      expect.stringContaining('unknown product "Gypsum board"'),
      expect.stringContaining('client "Nobody" is not in the clients sheet'),
    ]);
  });

  it('fixes delivery dates whose day and month Excel swapped', () => {
    expect(deliveryDate(new Date('2026-09-02'), '2026-02-08')).toBe(
      '2026-02-09',
    );
    expect(deliveryDate(new Date('2026-02-20'), '2026-02-08')).toBe(
      '2026-02-20',
    );
    expect(deliveryDate('21/2/2026', '2026-02-19')).toBe('2026-02-21');
    expect(deliveryDate('sent 27/10', '2026-09-16')).toBeNull();
  });

  it('maps steel by provider, size and grade', () => {
    expect(resolveItem('steel 8mm G40', 'Sabic')?.erpName).toBe(
      'Hadeed (Sabic), Steel Rebar, Grade 40, D:08mm, L:06 M',
    );
    expect(resolveItem('Steel 8mm', 'Sabic')?.erpName).toBe(
      'Sabic, Steel Rebar, Grade 60, D:8mm, L:12 M',
    );
    expect(resolveItem('Steel 14mm', 'Itifaq')?.erpName).toBe(
      'Itfaq, Steel Rebar, Grade 60, D:14mm , L:12 M',
    );
    expect(resolveItem('Steel 12_14_16_18_20', 'Watani')?.manual).toMatchObject(
      { product: 'Rebar G60 · mixed sizes', spec: '12-14-16-18-20' },
    );
    expect(resolveItem('Steel 12mm', 'Unknown Mill')).toBeNull();
  });
});
