// POST /api/acct/shop-transfer — reserve all VIP points once, then credit YAS SHOP idempotently.
import {
  handler, json, HttpError, verifyIdToken, readJson, getDocMeta, queryEq, commit, write, mustCommit,
} from '../../_lib/fb.js';
import { accountByUid, usd, rid } from '../../_lib/vip.js';
import { callShop } from '../../_lib/shop-bridge.js';

const cents = (points) => Math.floor(Math.max(0, Math.floor(Number(points) || 0)) / 10) / 100;

async function markTransfer(env, id, status, extra = {}, accountNumber = '') {
  for (let i = 0; i < 3; i++) {
    const snap = await getDocMeta(env, `shopTransfers/${id}`);
    if (!snap) throw new HttpError(502, 'سجل التحويل غير موجود؛ لا تعِد الخصم يدوياً');
    const writes = [write(env, `shopTransfers/${id}`, {
      set: [[['status'], status], ...Object.entries(extra).map(([k, v]) => [[k], v])],
      ts: [['updatedAt']], updateTime: snap.updateTime,
    })];
    if (accountNumber) {
      const account = await getDocMeta(env, `vipAccounts/${accountNumber}`);
      if (account && account.data.shopPendingTransferId === id) {
        writes.push(write(env, `vipAccounts/${accountNumber}`, {
          set: [[['shopPendingTransferId'], '']], updateTime: account.updateTime,
        }));
      }
    }
    const r = await commit(env, writes);
    if (r.ok) return true;
    if (r.status !== 409) mustCommit(r, 'Update transfer status');
  }
  throw new HttpError(502, 'تعذّر تحديث سجل التحويل؛ سيظل قابلاً للاستكمال بأمان');
}

async function refundReservation(env, transfer) {
  const accountPath = `vipAccounts/${transfer.number}`;
  const transferPath = `shopTransfers/${transfer.id}`;
  for (let i = 0; i < 3; i++) {
    const [account, ledger] = await Promise.all([
      getDocMeta(env, accountPath), getDocMeta(env, transferPath),
    ]);
    if (!account || !ledger) throw new HttpError(502, 'تعذّر التحقق من سجل الاسترداد؛ لا تعِد العملية يدوياً');
    if (ledger.data.status === 'refunded') return true;
    if (ledger.data.status !== 'pending') throw new HttpError(409, 'تم تغيير حالة التحويل؛ لم تُعَد النقاط تلقائياً');
    const writes = [
      write(env, accountPath, {
        set: [[['shopPendingTransferId'], account.data.shopPendingTransferId === transfer.id ? '' : account.data.shopPendingTransferId || '']],
        inc: [[['points'], transfer.points]], updateTime: account.updateTime,
      }),
      write(env, transferPath, {
        set: [[['status'], 'refunded'], [['refundReason'], 'YAS SHOP لم يضف الرصيد']],
        ts: [['updatedAt']], updateTime: ledger.updateTime,
      }),
    ];
    const result = await commit(env, writes);
    if (result.ok) return true;
    if (result.status !== 409) mustCommit(result, 'Refund reserved VIP points');
  }
  throw new HttpError(502, 'تعذّر تأكيد إعادة النقاط؛ ستبقى العملية قيد المراجعة الآمنة');
}

export const onRequest = handler(async ({ request, env }) => {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST');
  const { uid } = await verifyIdToken(env, request);
  await readJson(request); // endpoint intentionally accepts no amount or destination from the client
  const found = await accountByUid(env, uid);
  if (!found) throw new HttpError(404, 'حساب YASJOY VIP غير موجود');
  const { number } = found;
  const source = await getDocMeta(env, `vipAccounts/${number}`);
  if (!source) throw new HttpError(404, 'حساب YASJOY VIP غير موجود');
  const acc = source.data;
  if (acc.methodId !== 'yas-shop') throw new HttpError(403, 'اختر فئة YAS SHOP واربط رقم VIP أولاً');
  const shopVipNumber = String(acc.walletNumber || '').trim().toUpperCase();
  if (!/^VIP-\d{6}$/.test(shopVipNumber)) throw new HttpError(409, 'رقم YAS SHOP VIP غير صالح؛ أعد ربط الحساب');

  let pending = null;
  const pendingId = String(acc.shopPendingTransferId || '');
  if (/^[A-Za-z0-9_-]{12,50}$/.test(pendingId)) {
    const pendingDoc = await getDocMeta(env, `shopTransfers/${pendingId}`);
    if (pendingDoc && pendingDoc.data.uid === uid && pendingDoc.data.status === 'pending') pending = { id: pendingId, data: pendingDoc.data };
  }
  if (!pending) {
    const rows = await queryEq(env, 'shopTransfers', 'number', number, 100);
    pending = rows.filter((x) => x.data.uid === uid && x.data.status === 'pending')
      .sort((a, b) => Date.parse(b.data.createdAt || 0) - Date.parse(a.data.createdAt || 0))[0] || null;
  }
  let transfer;
  if (pending) {
    transfer = { id: pending.id, ...pending.data };
  } else {
    const status = await callShop(env, 'linkStatus', { yasjoyUid: uid, number: shopVipNumber });
    if (!status.linked || status.status !== 'active') throw new HttpError(403, 'يجب التحقق من ملكية حساب YAS SHOP وأن تكون العضوية نشطة');
    if (status.transfersEnabled === false) throw new HttpError(403, 'التحويلات متوقفة حالياً من إدارة YAS SHOP');
    const points = Math.floor(Number(acc.points) || 0);
    if (points < Number(status.minPoints || 5000)) {
      throw new HttpError(400, `الحد الأدنى للتحويل هو ${Number(status.minPoints || 5000).toLocaleString('en-US')} نقطة`);
    }
    const amount = cents(points);
    if (!(amount > 0)) throw new HttpError(400, 'رصيد النقاط لا يساوي سنتاً واحداً على الأقل');
    const id = rid();
    const transferPath = `shopTransfers/${id}`;
    const r = await commit(env, [
      write(env, `vipAccounts/${number}`, {
        set: [[['points'], 0], [['shopPendingTransferId'], id]],
        updateTime: source.updateTime,
      }),
      write(env, transferPath, {
        set: [
          [['number'], number], [['uid'], uid], [['shopVipNumber'], shopVipNumber],
          [['points'], points], [['amount'], amount], [['status'], 'pending'],
          [['source'], 'YASJOY VIP'],
        ],
        ts: [['createdAt'], ['updatedAt']], exists: false,
      }),
    ]);
    if (!r.ok) {
      if (r.status === 409) throw new HttpError(409, 'تغيّر الرصيد للتو. حدّث الصفحة ثم أعد المحاولة');
      mustCommit(r, 'Reserve YASJOY VIP points');
    }
    transfer = { id, number, uid, shopVipNumber, points, amount, status: 'pending' };
  }

  // The same transfer ID is reused on retry. YAS SHOP rejects duplicate credits atomically.
  let credited;
  try {
    credited = await callShop(env, 'credit', {
      transferId: transfer.id, number: transfer.shopVipNumber,
      yasjoyUid: uid, points: Number(transfer.points),
    });
  } catch (e) {
    // Only a definitive rejection from YAS SHOP proves no credit was applied.
    if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429) {
      await refundReservation(env, transfer);
      throw new HttpError(e.status, e.message);
    }
    // Network/5xx failures are ambiguous. Keep points reserved and retry with the same transfer ID.
    return json({
      ok: true, pending: true, transferId: transfer.id,
      points: Number(transfer.points),
      message: 'التحويل قيد المعالجة. أعد الضغط على زر التحويل للمحاولة الآمنة؛ لن تُخصم النقاط مرة أخرى.',
    }, 202);
  }

  // A failure to update this ledger is not a reason to refund: SHOP may already have credited.
  // A retry will receive the same successful idempotent credit response and can finish this step.
  await markTransfer(env, transfer.id, 'completed', {
    creditedAmount: Number(credited.amount) || Number(transfer.amount) || 0,
    duplicateCredit: credited.duplicate === true,
  }, transfer.number);
  return json({
    ok: true, completed: true, transferId: transfer.id,
    points: Number(transfer.points), usd: usd(transfer.points),
    amount: Number(credited.amount) || Number(transfer.amount) || 0,
  });
});
