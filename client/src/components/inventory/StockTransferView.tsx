import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  cancelStockTransfer,
  createStockTransfer,
  dispatchStockTransfer,
  fetchStockTransferReceivePreview,
  getBranchStock,
  getNextStockTransferNumber,
  getStockTransfer,
  getStockTransfers,
  receiveStockTransfer,
  type StockTransferSummary,
  type TransferStockItem,
  type User,
} from '../../api';
import { BranchContext } from '../../contexts/BranchContext';
import type { Branch, ReceivePreviewResponse, StockMove, StockTransfer, StockTransferLine } from '../../../../shared/types';
import { StatCard } from '../common/BentoUI';
import { ConfirmModal } from '../common/ConfirmModal';
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  FileTextIcon,
  InboxIcon,
  PackageIcon,
  PlusIcon,
  PrinterIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  TruckIcon,
  XIcon,
} from './InventoryIcons';
import './StockTransfer.css';

/*
 * Stock Transfer for a medical shop.
 * Medicines move batch by batch: the batch with the earliest expiry goes first, expired batches never move.
 *   Send      → stock comes off the sending branch at once (−).
 *   Receive   → the receiving branch checks what arrived and it is added there (+), as the same batch,
 *               expiry and MRP. A shortage needs a reason and is not added.
 *   Cancel    → a transfer that is on the way puts the stock back into its batch at the sending branch.
 */

interface StockTransferViewProps {
  user: User;
  onNavigateToTab?: (tab: string) => void;
  showToast?: (msg: string, type?: 'info' | 'error' | 'success') => void;
  selectedBranch?: string;
  onReloadItems?: () => void;
}

type View = { kind: 'list' } | { kind: 'create' } | { kind: 'details'; id: string; receive?: boolean };
type Tab = 'all' | 'to_receive' | 'on_the_way' | 'draft' | 'done' | 'incoming' | 'outgoing' | 'cancelled';
type Detail = Awaited<ReturnType<typeof getStockTransfer>>;

const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'to_receive', label: 'To receive' },
  { id: 'on_the_way', label: 'On the way' },
  { id: 'draft', label: 'Drafts' },
  { id: 'done', label: 'Received' },
  { id: 'incoming', label: 'Incoming' },
  { id: 'outgoing', label: 'Outgoing' },
  { id: 'cancelled', label: 'Cancelled' },
];

const TAB_QUERY: Record<Tab, { status?: string; direction?: 'incoming' | 'outgoing' }> = {
  all: {},
  to_receive: { status: 'in_transit', direction: 'incoming' },
  on_the_way: { status: 'in_transit', direction: 'outgoing' },
  draft: { status: 'draft', direction: 'outgoing' },
  done: { status: 'done' },
  incoming: { direction: 'incoming' },
  outgoing: { direction: 'outgoing' },
  cancelled: { status: 'cancelled' },
};

const STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: 'Draft', tone: 'slate' },
  requested: { label: 'Requested', tone: 'slate' },
  approved: { label: 'Approved', tone: 'blue' },
  in_transit: { label: 'On the way', tone: 'amber' },
  partially_received: { label: 'Received (short)', tone: 'orange' },
  received: { label: 'Received', tone: 'green' },
  completed: { label: 'Received', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'red' },
};

// ── Quantities: qty_milli is thousandths of a pack (strip); loose tablets are a share of the strip ───────────

const packSize = (upp?: number | null) => Math.max(1, Math.round(Number(upp) || 1));
const trim = (n: number) => String(Math.round(n * 1000) / 1000);
/** Packs of mixed medicines, for totals: 2 decimals, with the sign. */
const packs = (milli: number) => `${milli < 0 ? '−' : ''}${Math.round(Math.abs(milli) / 10) / 100}`;

function split(milli: number, upp?: number | null): { packs: number; loose: number } {
  const u = packSize(upp);
  if (u <= 1) return { packs: milli / 1000, loose: 0 };
  let packs = Math.floor(milli / 1000 + 1e-9);
  let loose = Math.round(((milli - packs * 1000) / 1000) * u);
  if (loose >= u) { packs += 1; loose = 0; }
  return { packs, loose };
}

function toMilli(packs: string | number, loose: string | number, upp?: number | null): number {
  const u = packSize(upp);
  const p = Number(packs) || 0;
  const l = u > 1 ? Number(loose) || 0 : 0;
  return Math.round(p * 1000) + (u > 1 ? Math.round((l / u) * 1000) : 0);
}

function looseWord(form?: string | null): string {
  return /cap/i.test(form ?? '') ? 'caps' : 'tabs';
}

function fmtQty(milli: number, upp?: number | null, unit?: string | null, form?: string | null): string {
  const u = packSize(upp);
  const sign = milli < 0 ? '−' : '';
  const m = Math.abs(milli);
  if (u <= 1) return `${sign}${trim(m / 1000)} ${unit && unit !== 'pcs' ? unit : 'nos'}`;
  const { packs, loose } = split(m, u);
  const p = `${packs} ${packs === 1 ? 'strip' : 'strips'}`;
  if (!loose) return `${sign}${p}`;
  return `${sign}${packs ? `${p} + ` : ''}${loose} ${looseWord(form)}`;
}

const rupees = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function fmtDate(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v.length <= 10 ? `${v}T00:00:00` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtDateTime(v?: string | null): string {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** MM/YY, the way a strip shows it. */
function fmtExpiry(v?: string | null): string {
  if (!v) return '—';
  const m = /^(\d{4})-(\d{2})/.exec(v);
  return m ? `${m[2]}/${m[1].slice(2)}` : v;
}

function expiryTone(v?: string | null): '' | 'soon' | 'expired' {
  if (!v) return '';
  const d = new Date(`${v.slice(0, 10)}T00:00:00`).getTime();
  if (Number.isNaN(d)) return '';
  const days = (d - Date.now()) / 86_400_000;
  if (days < 0) return 'expired';
  return days <= 90 ? 'soon' : '';
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const same = (a?: string | null, b?: string | null) => Boolean(a && b && a.trim().toUpperCase() === b.trim().toUpperCase());

function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: 'slate' };
  return <span className={`trf-pill trf-${s.tone}`}>{s.label}</span>;
}

/** Category → medicines, total quantity and value, for the summary boxes. */
function categorySummary(rows: { category?: string | null; itemId: string; qtyMilli: number; valueMinor: number }[]) {
  const map = new Map<string, { items: Set<string>; packs: number; valueMinor: number }>();
  for (const r of rows) {
    const key = (r.category || '').trim() || 'No category';
    const e = map.get(key) ?? { items: new Set<string>(), packs: 0, valueMinor: 0 };
    e.items.add(r.itemId);
    e.packs += r.qtyMilli / 1000;
    e.valueMinor += r.valueMinor;
    map.set(key, e);
  }
  return [...map.entries()]
    .map(([name, e]) => ({ name, medicines: e.items.size, packs: e.packs, valueMinor: e.valueMinor }))
    .sort((a, b) => b.medicines - a.medicines || a.name.localeCompare(b.name));
}

function CategorySummary({ rows }: { rows: ReturnType<typeof categorySummary> }) {
  if (!rows.length) return null;
  return (
    <div className="trf-cats">
      {rows.map((c) => (
        <div key={c.name} className="trf-cat">
          <span className="trf-cat-name">{c.name}</span>
          <span className="trf-cat-meta">
            {c.medicines} {c.medicines === 1 ? 'medicine' : 'medicines'} · {trim(Math.round(c.packs * 100) / 100)} packs
            {c.valueMinor > 0 && <> · {rupees(c.valueMinor)}</>}
          </span>
        </div>
      ))}
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

export const StockTransferView: React.FC<StockTransferViewProps> = ({
  user,
  showToast = (msg) => console.log(msg),
  selectedBranch,
  onReloadItems,
}) => {
  const branchCtx = useContext(BranchContext);
  const toast = useRef(showToast);
  toast.current = showToast;

  const [view, setView] = useState<View>({ kind: 'list' });
  const [branches, setBranches] = useState<Branch[]>([]);

  useEffect(() => {
    api<{ branches: Branch[] }>('/api/branches?for=transfer_destinations')
      .then((r) => setBranches(r.branches || []))
      .catch((e) => toast.current(e?.message || 'Could not load branches', 'error'));
  }, []);

  const allBranches = branches.length ? branches : branchCtx?.branches || [];
  const isAdmin = ['owner', 'admin'].includes(String(user?.role)) || String(user?.role).toUpperCase() === 'SUPER_ADMIN';

  /** The branch this screen works for: the one picked at the top, or the user's own branch. */
  const current: Branch | null = useMemo(() => {
    const find = (key?: string | null) =>
      key ? allBranches.find((b) => b.id === key || same(b.code, key)) ?? null : null;
    if (!isAdmin) return find(user?.branchId) ?? find(user?.assignedLocation) ?? branchCtx?.activeBranch ?? null;
    const scope = (branchCtx?.selectedBranch || selectedBranch || '').trim();
    if (scope && scope.toLowerCase() !== 'all') {
      const m = find(scope);
      if (m) return m;
    }
    return branchCtx?.activeBranch ?? allBranches.find((b) => same(b.code, 'MAIN')) ?? allBranches[0] ?? null;
  }, [allBranches, isAdmin, user?.branchId, user?.assignedLocation, branchCtx?.selectedBranch, branchCtx?.activeBranch, selectedBranch]);

  const isMine = useCallback(
    (code?: string | null, name?: string | null) =>
      Boolean(current && (same(code, current.code) || same(code, current.id) || same(name, current.name))),
    [current],
  );

  // A different branch picked at the top: start again from the list.
  const branchKey = current?.id ?? '';
  const lastBranch = useRef(branchKey);

  useEffect(() => {
    if (lastBranch.current && lastBranch.current !== branchKey) setView({ kind: 'list' });
    lastBranch.current = branchKey;
  }, [branchKey]);

  const done = (message: string) => {
    toast.current(message, 'success');
    onReloadItems?.();
  };

  if (view.kind === 'create' && current) {
    return (
      <CreateTransfer
        from={current}
        destinations={allBranches.filter((b) => b.id !== current.id && b.active !== false)}
        onBack={() => setView({ kind: 'list' })}
        onDone={(id, message) => { done(message); setView({ kind: 'details', id }); }}
        toast={(m, t) => toast.current(m, t)}
      />
    );
  }
  if (view.kind === 'details') {
    return (
      <TransferDetails
        id={view.id}
        startReceiving={Boolean(view.receive)}
        isMine={isMine}
        onBack={() => setView({ kind: 'list' })}
        onChanged={done}
        toast={(m, t) => toast.current(m, t)}
      />
    );
  }
  return (
    <TransferList
      current={current}
      branchCount={allBranches.length}
      isMine={isMine}
      onCreate={() => setView({ kind: 'create' })}
      onOpen={(id, receive) => setView({ kind: 'details', id, receive })}
    />
  );
};

type Toast = (msg: string, type?: 'info' | 'error' | 'success') => void;

// ── List ────────────────────────────────────────────────────────────────────────────────────────────────────────

function TransferList({
  current,
  branchCount,
  isMine,
  onCreate,
  onOpen,
}: {
  current: Branch | null;
  branchCount: number;
  isMine: (code?: string | null, name?: string | null) => boolean;
  onCreate: () => void;
  onOpen: (id: string, receive?: boolean) => void;
}) {
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<StockTransfer[]>([]);
  const [summary, setSummary] = useState<StockTransferSummary | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!current) return;
    const n = ++seq.current;
    setLoading(true);
    setError('');
    try {
      const res = await getStockTransfers({ ...TAB_QUERY[tab], search: query || undefined, page, limit: 15 });
      if (n !== seq.current) return;
      setRows(res.transfers || []);
      setSummary(res.summary ?? null);
      setTotalPages(Math.max(1, res.totalPages || 1));
      setTotal(res.total || 0);
    } catch (e: any) {
      if (n !== seq.current) return;
      setError(e?.message || 'Could not load transfers');
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [current, tab, query, page]);

  useEffect(() => { void load(); }, [load]);

  const pick = (t: Tab) => { setTab(t); setPage(1); };
  const canSend = branchCount > 1;

  return (
    <div className="card trf-page">
      <div className="trf-head">
        <div>
          <h2 className="trf-title">Stock Transfer</h2>
          <p className="trf-subtitle">
            Send medicines to another branch batch by batch. Stock comes off this branch when sent and is added at the
            other branch when they receive it.
          </p>
        </div>
        <div className="trf-head-actions">
          {current && (
            <span className="trf-branch-chip" title="Transfers of this branch">
              <span className="trf-dot" /> {current.name}
            </span>
          )}
          <button type="button" className="trf-icon-btn" onClick={() => void load()} title="Refresh" aria-label="Refresh">
            <RefreshCwIcon size={16} />
          </button>
          <button type="button" className="btn btn-primary trf-btn" onClick={onCreate} disabled={!canSend || !current}>
            <PlusIcon size={16} /> New Transfer
          </button>
        </div>
      </div>

      {!canSend && (
        <div className="trf-note trf-note-warn">
          <AlertTriangleIcon size={16} /> Stock can be sent only between branches. Add a second branch to start transferring.
        </div>
      )}

      <div className="trf-stats">
        <StatCard
          icon={<InboxIcon size={18} />}
          iconVariant="amber"
          label="To receive"
          count={summary?.toReceive ?? '—'}
          hint="Sent to this branch, waiting for you to check and receive"
          isSelected={tab === 'to_receive'}
          onClick={() => pick('to_receive')}
        />
        <StatCard
          icon={<TruckIcon size={18} />}
          iconVariant="blue"
          label="On the way"
          count={summary?.onTheWay ?? '—'}
          hint="Sent from this branch, not received yet"
          isSelected={tab === 'on_the_way'}
          onClick={() => pick('on_the_way')}
        />
        <StatCard
          icon={<FileTextIcon size={18} />}
          iconVariant="slate"
          label="Drafts"
          count={summary?.drafts ?? '—'}
          hint="Saved, not sent. Stock is not touched yet"
          isSelected={tab === 'draft'}
          onClick={() => pick('draft')}
        />
        <StatCard
          icon={<CheckCircleIcon size={18} />}
          iconVariant="green"
          label="Received this month"
          count={summary?.doneThisMonth ?? '—'}
          hint="Transfers completed this month"
          isSelected={tab === 'done'}
          onClick={() => pick('done')}
        />
      </div>

      <div className="trf-toolbar">
        <div className="trf-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`trf-tab${tab === t.id ? ' on' : ''}`}
              onClick={() => pick(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <label className="trf-search">
          <SearchIcon size={15} />
          <input
            className="form-input"
            placeholder="Transfer no. or branch"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      <div className="trf-table-wrap">
        <table className="data-table trf-table">
          <thead>
            <tr>
              <th>Transfer No.</th>
              <th>Date</th>
              <th>From → To</th>
              <th className="num">Medicines</th>
              <th className="num">Received</th>
              <th>Status</th>
              <th aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const outgoing = isMine(t.fromBranch, t.fromBranchName);
              const incoming = isMine(t.toBranch, t.toBranchName);
              const canReceive = incoming && t.status === 'in_transit';
              const canDispatch = outgoing && t.status === 'draft';
              const sent = Number(t.totalQtyMilli ?? 0);
              const got = Number(t.totalReceivedMilli ?? 0);
              const isDone = ['completed', 'received', 'partially_received'].includes(t.status);
              return (
                <tr key={t.id} className="trf-row" onClick={() => onOpen(t.id)}>
                  <td>
                    <span className="trf-no">{t.transferNumber}</span>
                    {(outgoing || incoming) && (
                      <span className={`trf-dir ${outgoing ? 'out' : 'in'}`}>{outgoing ? 'Outgoing' : 'Incoming'}</span>
                    )}
                  </td>
                  <td>{fmtDate(t.transferDate)}</td>
                  <td>
                    <span className="trf-route">
                      <span className={outgoing ? 'me' : ''}>{t.fromBranchName || t.fromBranch}</span>
                      <ArrowRightIcon size={13} />
                      <span className={incoming ? 'me' : ''}>{t.toBranchName || t.toBranch}</span>
                    </span>
                  </td>
                  <td className="num">
                    {t.productsCount ?? t.itemsCount ?? 0}
                    {Number(t.itemsCount) > Number(t.productsCount ?? t.itemsCount) && (
                      <span className="trf-muted"> · {t.itemsCount} batches</span>
                    )}
                  </td>
                  <td className="num">
                    {isDone ? (
                      <span className={got < sent ? 'trf-short' : 'trf-ok'}>{sent ? `${Math.round((got / sent) * 100)}%` : '—'}</span>
                    ) : (
                      <span className="trf-muted">—</span>
                    )}
                  </td>
                  <td><StatusPill status={t.status} /></td>
                  <td className="trf-actions" onClick={(e) => e.stopPropagation()}>
                    {canReceive ? (
                      <button type="button" className="btn btn-primary trf-btn-sm" onClick={() => onOpen(t.id, true)}>Receive</button>
                    ) : canDispatch ? (
                      <button type="button" className="btn btn-secondary trf-btn-sm" onClick={() => onOpen(t.id)}>Review & send</button>
                    ) : (
                      <button type="button" className="trf-link" onClick={() => onOpen(t.id)}>View</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && !error && rows.length === 0 && (
          <div className="trf-empty">
            <PackageIcon size={30} />
            <p>{tab === 'to_receive' ? 'Nothing waiting to be received.' : 'No transfers here yet.'}</p>
            {canSend && tab === 'all' && !query && (
              <button type="button" className="btn btn-primary trf-btn" onClick={onCreate}><PlusIcon size={16} /> New Transfer</button>
            )}
          </div>
        )}
        {loading && rows.length === 0 && <div className="trf-empty"><p>Loading transfers…</p></div>}
        {error && (
          <div className="trf-empty">
            <p>{error}</p>
            <button type="button" className="trf-link" onClick={() => void load()}>Try again</button>
          </div>
        )}
      </div>

      <div className="trf-foot">
        <span className="trf-muted">{total} {total === 1 ? 'transfer' : 'transfers'}</span>
        {totalPages > 1 && (
          <div className="trf-pager">
            <button type="button" className="trf-icon-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
              <ArrowLeftIcon size={15} />
            </button>
            <span>Page {page} of {totalPages}</span>
            <button type="button" className="trf-icon-btn" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
              <ArrowRightIcon size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── New transfer ────────────────────────────────────────────────────────────────────────────────────────────────

interface DraftLine {
  key: string;
  item: TransferStockItem;
  /** '' = earliest expiry first (FEFO); otherwise batchNo|expiry of one batch. */
  batch: string;
  packs: string;
  loose: string;
}

const batchKey = (b: { batchNo: string | null; expiry: string | null }) => `${b.batchNo ?? ''}|${b.expiry ?? ''}`;

function lineInfo(l: DraftLine) {
  const upp = packSize(l.item.unitsPerPack);
  const b = l.batch ? (l.item.batches ?? []).find((x) => batchKey(x) === l.batch) : undefined;
  const available = b ? b.remainingMilli : Number(l.item.transferableMilli ?? l.item.availableStockMilli ?? 0);
  const qty = toMilli(l.packs, l.loose, upp);
  const firstGood = (l.item.batches ?? []).find((x) => !x.expired && x.remainingMilli > 0);
  const mrp = b?.mrpMinor || firstGood?.mrpMinor || Number(l.item.mrpMinor || 0);
  const cost = b?.costMinor || firstGood?.costMinor || 0;
  return { upp, batch: b, available, qty, mrp, cost };
}

function CreateTransfer({
  from,
  destinations,
  onBack,
  onDone,
  toast,
}: {
  from: Branch;
  destinations: Branch[];
  onBack: () => void;
  onDone: (id: string, message: string) => void;
  toast: Toast;
}) {
  const [to, setTo] = useState(destinations.length === 1 ? destinations[0].code : '');
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [number, setNumber] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<TransferStockItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const [saving, setSaving] = useState<'' | 'draft' | 'send'>('');
  const [confirmSend, setConfirmSend] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef(new Map<string, HTMLInputElement>());

  useEffect(() => {
    getNextStockTransferNumber(from.code).then((r) => setNumber(r.nextTransferNumber)).catch(() => {});
    searchRef.current?.focus();
  }, [from.code]);

  // Medicine search in the sending branch's stock.
  const seq = useRef(0);

  useEffect(() => {
    const q = term.trim();
    const n = ++seq.current;
    if (q.length < 2) { setResults([]); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(() => {
      getBranchStock(from.code, q, 30)
        .then((r) => { if (n === seq.current) { setResults(r.items || []); setActive(0); } })
        .catch((e) => { if (n === seq.current) toast(e?.message || 'Search failed', 'error'); })
        .finally(() => { if (n === seq.current) setSearching(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [term, from.code, toast]);

  const add = (item: TransferStockItem) => {
    const sendable = Number(item.transferableMilli ?? item.availableStockMilli ?? 0);
    if (sendable <= 0) {
      toast(
        Number(item.expiredMilli) > 0
          ? `${item.name}: all stock is expired. Expired medicines cannot be transferred.`
          : `${item.name} has no stock in ${from.name}.`,
        'error',
      );
      return;
    }
    const existing = lines.find((l) => l.item.id === item.id && !l.batch);
    if (existing) {
      qtyRefs.current.get(existing.key)?.focus();
    } else {
      const key = `${item.id}-${Date.now()}`;
      setLines((ls) => [...ls, { key, item, batch: '', packs: '1', loose: '' }]);
      setTimeout(() => qtyRefs.current.get(key)?.select(), 30);
    }
    setTerm('');
    setResults([]);
  };

  const update = (key: string, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));

  // Checks before saving: quantity, stock per line, and per medicine across its lines.
  const problems = useMemo(() => {
    const out = new Map<string, string>();
    const perItem = new Map<string, number>();
    const seen = new Set<string>();
    for (const l of lines) {
      const info = lineInfo(l);
      const dupKey = `${l.item.id}|${l.batch}`;
      if (seen.has(dupKey)) out.set(l.key, 'Already added — change the quantity on the other row');
      seen.add(dupKey);
      if (info.qty <= 0) out.set(l.key, 'Enter a quantity');
      else if (info.qty > info.available) out.set(l.key, `Only ${fmtQty(info.available, info.upp, l.item.unit, l.item.productForm)} can be sent`);
      perItem.set(l.item.id, (perItem.get(l.item.id) ?? 0) + info.qty);
    }
    for (const l of lines) {
      const total = perItem.get(l.item.id) ?? 0;
      const sendable = Number(l.item.transferableMilli ?? l.item.availableStockMilli ?? 0);
      if (!out.has(l.key) && total > sendable) {
        out.set(l.key, `${fmtQty(total, l.item.unitsPerPack, l.item.unit, l.item.productForm)} asked in all, only ${fmtQty(sendable, l.item.unitsPerPack, l.item.unit, l.item.productForm)} can be sent`);
      }
    }
    return out;
  }, [lines]);

  const totals = useMemo(() => {
    let mrp = 0;
    let cost = 0;
    const rows = lines.map((l) => {
      const i = lineInfo(l);
      mrp += (i.qty / 1000) * i.mrp;
      cost += (i.qty / 1000) * i.cost;
      return { category: l.item.category, itemId: l.item.id, qtyMilli: i.qty, valueMinor: (i.qty / 1000) * i.mrp };
    });
    return { mrp, cost, categories: categorySummary(rows), medicines: new Set(lines.map((l) => l.item.id)).size };
  }, [lines]);

  const toBranch = destinations.find((b) => b.code === to);
  const ready = Boolean(toBranch) && lines.length > 0 && problems.size === 0;

  const save = async (send: boolean) => {
    if (!toBranch) { toast('Choose the branch to send to', 'error'); return; }
    if (!lines.length) { toast('Add at least one medicine', 'error'); return; }
    if (problems.size) { toast('Fix the highlighted rows first', 'error'); return; }
    setSaving(send ? 'send' : 'draft');
    try {
      const res = await createStockTransfer({
        fromBranch: from.code,
        toBranch: toBranch.code,
        transferDate: date,
        notes: notes.trim() || undefined,
        dispatch: send,
        lines: lines.map((l) => {
          const i = lineInfo(l);
          return {
            itemId: l.item.id,
            qtyMilli: i.qty,
            unit: l.item.unit || 'pcs',
            ...(i.batch ? { batchNo: i.batch.batchNo ?? undefined, expiry: i.batch.expiry ?? undefined } : {}),
          };
        }),
      });
      onDone(res.transferId, res.message || (send ? 'Transfer sent' : 'Draft saved'));
    } catch (e: any) {
      toast(e?.message || 'Could not save the transfer', 'error');
    } finally {
      setSaving('');
      setConfirmSend(false);
    }
  };

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    if (e.key === 'Enter' && results[active]) { e.preventDefault(); add(results[active]); }
    if (e.key === 'Escape') { setTerm(''); setResults([]); }
  };

  return (
    <div className="card trf-page">
      <div className="trf-head">
        <div className="trf-head-left">
          <button type="button" className="trf-icon-btn" onClick={onBack} aria-label="Back to transfers"><ArrowLeftIcon size={16} /></button>
          <div>
            <h2 className="trf-title">New Stock Transfer {number && <span className="trf-number">{number}</span>}</h2>
            <p className="trf-subtitle">Pick medicines from {from.name}'s stock. The batch with the earliest expiry is sent first; expired stock is never sent.</p>
          </div>
        </div>
      </div>

      <div className="trf-create">
        <div className="trf-create-main">
          <div className="trf-route-card">
            <div className="trf-route-box">
              <span className="trf-label">From</span>
              <strong>{from.name}</strong>
              <span className="trf-muted">{from.code} · stock goes out</span>
            </div>
            <span className="trf-route-arrow"><TruckIcon size={20} /></span>
            <div className="trf-route-box">
              <label className="trf-label" htmlFor="trf-to">To</label>
              <select id="trf-to" className="form-input" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Choose branch…</option>
                {destinations.map((b) => <option key={b.id} value={b.code}>{b.name} ({b.code})</option>)}
              </select>
            </div>
            <div className="trf-route-box trf-small">
              <label className="trf-label" htmlFor="trf-date">Date</label>
              <input id="trf-date" type="date" className="form-input" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>

          <div className="trf-finder">
            <label className="trf-search trf-search-lg">
              <SearchIcon size={16} />
              <input
                ref={searchRef}
                className="form-input"
                placeholder="Search medicine by name, salt, company or barcode"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                onKeyDown={onSearchKey}
                aria-label="Search medicine"
              />
              {searching && <span className="trf-muted trf-search-state">Searching…</span>}
            </label>
            {results.length > 0 && (
              <ul className="trf-results" role="listbox">
                {results.map((r, i) => {
                  const sendable = Number(r.transferableMilli ?? r.availableStockMilli ?? 0);
                  const next = (r.batches ?? []).find((b) => !b.expired && b.remainingMilli > 0);
                  return (
                    <li
                      key={r.id}
                      role="option"
                      aria-selected={i === active}
                      className={`${i === active ? 'on' : ''}${sendable <= 0 ? ' none' : ''}`}
                      onMouseEnter={() => setActive(i)}
                      onMouseDown={(e) => { e.preventDefault(); add(r); }}
                    >
                      <div className="trf-res-main">
                        <strong>{r.name}</strong>
                        <span className="trf-muted">
                          {[r.company, r.composition].filter(Boolean).join(' · ') || r.sku || ''}
                        </span>
                      </div>
                      {r.category && <span className="trf-cat-chip">{r.category}</span>}
                      <div className="trf-res-stock">
                        <strong className={sendable > 0 ? '' : 'trf-short'}>{fmtQty(sendable, r.unitsPerPack, r.unit, r.productForm)}</strong>
                        <span className="trf-muted">
                          {next && (next.batchNo || next.expiry) ? `next: ${next.batchNo || 'no batch'} · exp ${fmtExpiry(next.expiry)}` : 'can be sent'}
                          {Number(r.expiredMilli) > 0 && <span className="trf-short"> · {fmtQty(Number(r.expiredMilli), r.unitsPerPack, r.unit, r.productForm)} expired</span>}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {term.trim().length >= 2 && !searching && results.length === 0 && (
              <div className="trf-results-empty">No medicine in {from.name} matches “{term.trim()}”.</div>
            )}
          </div>

          <div className="trf-table-wrap trf-lines">
            <table className="data-table trf-table">
              <thead>
                <tr>
                  <th>Medicine</th>
                  <th>Batch</th>
                  <th>Quantity</th>
                  <th className="num">MRP</th>
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => {
                  const i = lineInfo(l);
                  const err = problems.get(l.key);
                  const goodBatches = (l.item.batches ?? []).filter((b) => b.remainingMilli > 0);
                  return (
                    <tr key={l.key} className={err ? 'trf-row-err' : ''}>
                      <td>
                        <strong className="trf-med">{l.item.name}</strong>
                        <span className="trf-muted trf-block">
                          {[l.item.company, l.item.category].filter(Boolean).join(' · ') || '—'}
                          {i.upp > 1 && <> · {i.upp}/strip</>}
                        </span>
                        {err && <span className="trf-err">{err}</span>}
                      </td>
                      <td>
                        <select className="form-input trf-batch" value={l.batch} onChange={(e) => update(l.key, { batch: e.target.value })} aria-label={`Batch of ${l.item.name}`}>
                          <option value="">Earliest expiry first</option>
                          {goodBatches.map((b) => (
                            <option key={batchKey(b)} value={batchKey(b)} disabled={b.expired}>
                              {b.batchNo || 'No batch'} · exp {fmtExpiry(b.expiry)} · {fmtQty(b.remainingMilli, b.unitsPerPack || i.upp, l.item.unit, l.item.productForm)}{b.expired ? ' · EXPIRED' : ''}
                            </option>
                          ))}
                        </select>
                        <span className="trf-muted trf-block trf-can">
                          {i.batch && <span className={`trf-exp ${expiryTone(i.batch.expiry)}`}>Exp {fmtExpiry(i.batch.expiry)}</span>}
                          Can send: <strong>{fmtQty(i.available, i.upp, l.item.unit, l.item.productForm)}</strong>
                        </span>
                      </td>
                      <td>
                        <div className="trf-qty">
                          <input
                            ref={(el) => { if (el) qtyRefs.current.set(l.key, el); else qtyRefs.current.delete(l.key); }}
                            className="form-input"
                            type="number"
                            min={0}
                            step={i.upp > 1 ? 1 : 'any'}
                            value={l.packs}
                            onChange={(e) => update(l.key, { packs: e.target.value })}
                            onKeyDown={(e) => { if (e.key === 'Enter') searchRef.current?.focus(); }}
                            aria-label={`${i.upp > 1 ? 'Strips' : 'Quantity'} of ${l.item.name}`}
                          />
                          <span className="trf-unit">{i.upp > 1 ? 'strips' : l.item.unit && l.item.unit !== 'pcs' ? l.item.unit : 'nos'}</span>
                          {i.upp > 1 && (
                            <>
                              <input
                                className="form-input"
                                type="number"
                                min={0}
                                max={i.upp - 1}
                                value={l.loose}
                                placeholder="0"
                                onChange={(e) => update(l.key, { loose: e.target.value })}
                                aria-label={`Loose ${looseWord(l.item.productForm)} of ${l.item.name}`}
                              />
                              <span className="trf-unit">{looseWord(l.item.productForm)}</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="num">{i.mrp ? rupees(i.mrp) : '—'}</td>
                      <td>
                        <button type="button" className="trf-icon-btn trf-danger" onClick={() => remove(l.key)} aria-label={`Remove ${l.item.name}`}>
                          <Trash2Icon size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {lines.length === 0 && (
              <div className="trf-empty">
                <PackageIcon size={28} />
                <p>Search a medicine above and press Enter to add it.</p>
              </div>
            )}
          </div>

          <label className="trf-notes">
            <span className="trf-label">Note (optional)</span>
            <input className="form-input" value={notes} maxLength={300} placeholder="e.g. Urgent — out of stock at branch" onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <aside className="trf-side">
          <h3 className="trf-side-title">Summary</h3>
          <div className="trf-side-figures">
            <div><span className="trf-muted">Medicines</span><strong>{totals.medicines}</strong></div>
            <div><span className="trf-muted">Lines</span><strong>{lines.length}</strong></div>
            <div><span className="trf-muted">MRP value</span><strong>{rupees(totals.mrp)}</strong></div>
            <div><span className="trf-muted">Cost value</span><strong>{rupees(totals.cost)}</strong></div>
          </div>
          <h4 className="trf-side-sub">By category</h4>
          {totals.categories.length ? <CategorySummary rows={totals.categories} /> : <p className="trf-muted trf-small-text">Nothing added yet.</p>}
          <h4 className="trf-side-sub">What happens to stock</h4>
          <div className="trf-effect">
            <div className="trf-effect-row minus">
              <span>{from.name}</span>
              <strong>− on Send</strong>
            </div>
            <div className="trf-effect-row plus">
              <span>{toBranch?.name ?? 'Receiving branch'}</span>
              <strong>+ on Receive</strong>
            </div>
            <p className="trf-muted trf-small-text">A draft does not touch stock. Same batch, expiry and MRP reach the other branch.</p>
          </div>
          <div className="trf-side-actions">
            <button type="button" className="btn btn-primary trf-btn" disabled={!ready || Boolean(saving)} onClick={() => setConfirmSend(true)}>
              <TruckIcon size={16} /> {saving === 'send' ? 'Sending…' : 'Send now'}
            </button>
            <button type="button" className="btn btn-secondary trf-btn" disabled={!toBranch || !lines.length || problems.size > 0 || Boolean(saving)} onClick={() => void save(false)}>
              {saving === 'draft' ? 'Saving…' : 'Save as draft'}
            </button>
          </div>
        </aside>
      </div>

      <ConfirmModal
        isOpen={confirmSend}
        title="Send this transfer?"
        variant="info"
        confirmText={saving === 'send' ? 'Sending…' : 'Send now'}
        message={
          <>
            {totals.medicines} {totals.medicines === 1 ? 'medicine' : 'medicines'} ({lines.length} {lines.length === 1 ? 'line' : 'lines'}) will be
            deducted from <strong>{from.name}</strong> now and added to <strong>{toBranch?.name}</strong> when they receive it.
          </>
        }
        onConfirm={() => { if (!saving) void save(true); }}
        onCancel={() => setConfirmSend(false)}
      />
    </div>
  );
}

// ── Details, send, receive, cancel ───────────────────────────────────────────────────────────────────────────────

interface ReceiveRow { packs: string; loose: string; reason: string }

function TransferDetails({
  id,
  startReceiving,
  isMine,
  onBack,
  onChanged,
  toast,
}: {
  id: string;
  startReceiving: boolean;
  isMine: (code?: string | null, name?: string | null) => boolean;
  onBack: () => void;
  onChanged: (message: string) => void;
  toast: Toast;
}) {
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [receiving, setReceiving] = useState(false);
  const [rec, setRec] = useState<Record<string, ReceiveRow>>({});
  const [busy, setBusy] = useState<'' | 'send' | 'receive' | 'cancel'>('');
  const [ask, setAsk] = useState<'' | 'send' | 'receive' | 'cancel'>('');
  const [cancelReason, setCancelReason] = useState('');
  const [preview, setPreview] = useState<ReceivePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [newItemPrices, setNewItemPrices] = useState<Record<string, { cost: string; price: string; mrp: string }>>({});

  const load = useCallback(async () => {
    try {
      const d = await getStockTransfer(id);
      setData(d);
      setError('');
      return d;
    } catch (e: any) {
      setError(e?.message || 'Could not open the transfer');
      return null;
    }
  }, [id]);

  const startReceive = (d: Detail) => {
    const rows: Record<string, ReceiveRow> = {};
    for (const l of d.lines) {
      const s = split(Number(l.qtyMilli), l.unitsPerPack);
      rows[l.id] = { packs: trim(s.packs), loose: s.loose ? String(s.loose) : '', reason: '' };
    }
    setRec(rows);
    setReceiving(true);
  };

  const newItemValidationErrors = useMemo(() => {
    const errs = new Map<string, string>();
    if (!preview) return errs;
    for (const ni of preview.newItems) {
      const row = newItemPrices[ni.lineId];
      if (!row) continue;
      const cost = Number(row.cost);
      const price = Number(row.price);
      const mrp = Number(row.mrp);
      if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(price) || price < 0 || !Number.isFinite(mrp) || mrp < 0) {
        errs.set(ni.lineId, 'Prices and cost cannot be negative');
      } else if (price > mrp) {
        errs.set(ni.lineId, 'Selling price must be ≤ MRP');
      }
    }
    return errs;
  }, [preview, newItemPrices]);

  useEffect(() => {
    void load().then((d) => {
      if (d && startReceiving && d.transfer.status === 'in_transit' && isMine(d.transfer.toBranch, d.transfer.toBranchName)) startReceive(d);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  if (error && !data) {
    return (
      <div className="card trf-page">
        <div className="trf-head-left">
          <button type="button" className="trf-icon-btn" onClick={onBack} aria-label="Back"><ArrowLeftIcon size={16} /></button>
          <p>{error}</p>
        </div>
      </div>
    );
  }
  if (!data) return <div className="card trf-page"><div className="trf-empty"><p>Opening transfer…</p></div></div>;

  const t = data.transfer;
  const lines = data.lines;
  const outgoing = isMine(t.fromBranch, t.fromBranchName);
  const incoming = isMine(t.toBranch, t.toBranchName);
  const isDone = ['completed', 'received', 'partially_received'].includes(t.status);
  const sentTotal = lines.reduce((s, l) => s + Number(l.qtyMilli), 0);

  const recMilli = (l: StockTransferLine) => {
    const r = rec[l.id];
    return r ? toMilli(r.packs, r.loose, l.unitsPerPack) : Number(l.qtyMilli);
  };
  const recProblems = new Map<string, string>();
  if (receiving) {
    for (const l of lines) {
      const got = recMilli(l);
      if (got < 0) recProblems.set(l.id, 'Cannot be negative');
      else if (got > Number(l.qtyMilli)) recProblems.set(l.id, 'More than what was sent');
      else if (got < Number(l.qtyMilli) && !rec[l.id]?.reason.trim()) recProblems.set(l.id, 'Say why it is short');
    }
  }

  const categories = categorySummary(
    lines.map((l) => ({ category: l.category, itemId: l.itemId, qtyMilli: Number(l.qtyMilli), valueMinor: (Number(l.qtyMilli) / 1000) * Number(l.mrpMinor || 0) })),
  );

  // Stock effect per medicine line, from the real stock moves of this transfer.
  const moved = (moves: StockMove[], l: StockTransferLine) =>
    moves.filter((m) => (m as any).refLineId === l.id || (m as any).ref_line_id === l.id).reduce((s, m) => s + Number(m.qtyMilli), 0);
  const srcMoves = data.stockMoves?.source ?? [];
  const dstMoves = data.stockMoves?.destination ?? [];
  const srcTotal = srcMoves.reduce((s, m) => s + Number(m.qtyMilli), 0);
  const dstTotal = dstMoves.reduce((s, m) => s + Number(m.qtyMilli), 0);

  const openReceiveConfirm = async () => {
    setPreviewLoading(true);
    try {
      const p = await fetchStockTransferReceivePreview(t.id);
      if (p.newItems && p.newItems.length > 0) {
        const init: Record<string, { cost: string; price: string; mrp: string }> = {};
        for (const ni of p.newItems) {
          init[ni.lineId] = {
            cost: (Number(ni.costMinor || 0) / 100).toFixed(2),
            price: (Number(ni.priceMinor || 0) / 100).toFixed(2),
            mrp: (Number(ni.mrpMinor || 0) / 100).toFixed(2),
          };
        }
        setNewItemPrices(init);
        setPreview(p);
      } else {
        setAsk('receive');
      }
    } catch (e: any) {
      toast(e?.message || 'Could not check destination products', 'error');
    } finally {
      setPreviewLoading(false);
    }
  };

  const run = async (what: 'send' | 'receive' | 'cancel', confirmedNewItems?: { lineId: string; costMinor: number; priceMinor: number; mrpMinor: number }[]) => {
    setBusy(what);
    try {
      let res: { message: string };
      if (what === 'send') res = await dispatchStockTransfer(t.id);
      else if (what === 'cancel') res = await cancelStockTransfer(t.id, cancelReason.trim() || undefined);
      else {
        res = await receiveStockTransfer(t.id, {
          lines: lines.map((l) => ({
            lineId: l.id,
            receivedQtyMilli: recMilli(l),
            discrepancyReason: rec[l.id]?.reason.trim() || undefined,
          })),
          ...(confirmedNewItems ? { newItems: confirmedNewItems } : {}),
        });
      }
      setReceiving(false);
      setAsk('');
      setPreview(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('stock_updated'));
      }
      onChanged(res.message || 'Done');
      await load();
    } catch (e: any) {
      if (what === 'receive' && e?.code === 'NEW_ITEMS_CONFIRMATION_REQUIRED') {
        setAsk('');
        await openReceiveConfirm();
        return;
      }
      toast(e?.message || 'Something went wrong', 'error');
      setAsk('');
    } finally {
      setBusy('');
    }
  };

  const steps = [
    { label: 'Created', at: t.createdAt, by: t.requestedByName, done: true },
    { label: 'Sent', at: t.dispatchedAt, by: t.dispatchedByName, done: Boolean(t.dispatchedAt) || ['in_transit', ...['completed', 'received', 'partially_received']].includes(t.status) },
    t.status === 'cancelled'
      ? { label: 'Cancelled', at: (data.activityLog || []).slice().reverse().find((a: any) => /cancel/i.test(String(a.action)))?.createdAt, by: (data.activityLog || []).slice().reverse().find((a: any) => /cancel/i.test(String(a.action)))?.userName, done: true, bad: true }
      : { label: t.status === 'partially_received' ? 'Received (short)' : 'Received', at: t.receivedAt, by: t.receivedByName, done: isDone },
  ];

  const print = () => printTransfer(t, lines);

  return (
    <div className="card trf-page">
      <div className="trf-head">
        <div className="trf-head-left">
          <button type="button" className="trf-icon-btn" onClick={onBack} aria-label="Back to transfers"><ArrowLeftIcon size={16} /></button>
          <div>
            <h2 className="trf-title">
              {t.transferNumber} <StatusPill status={t.status} />
            </h2>
            <p className="trf-subtitle">
              <span className="trf-route">
                <span className={outgoing ? 'me' : ''}>{t.fromBranchName}</span>
                <ArrowRightIcon size={13} />
                <span className={incoming ? 'me' : ''}>{t.toBranchName}</span>
              </span>
              {' · '}{fmtDate(t.transferDate)}
              {t.notes ? <> · “{t.notes}”</> : null}
            </p>
          </div>
        </div>
        <div className="trf-head-actions">
          <button type="button" className="trf-icon-btn" onClick={print} title="Print transfer note" aria-label="Print transfer note"><PrinterIcon size={16} /></button>
          {outgoing && (t.status === 'draft' || t.status === 'in_transit') && !receiving && (
            <button type="button" className="btn btn-secondary trf-btn trf-btn-danger" onClick={() => setAsk('cancel')} disabled={Boolean(busy)}>
              <XIcon size={15} /> Cancel transfer
            </button>
          )}
          {outgoing && t.status === 'draft' && (
            <button type="button" className="btn btn-primary trf-btn" onClick={() => setAsk('send')} disabled={Boolean(busy)}>
              <TruckIcon size={16} /> Send now
            </button>
          )}
          {incoming && t.status === 'in_transit' && !receiving && (
            <button type="button" className="btn btn-primary trf-btn" onClick={() => startReceive(data)}>
              <InboxIcon size={16} /> Receive stock
            </button>
          )}
        </div>
      </div>

      <ol className="trf-steps">
        {steps.map((s) => (
          <li key={s.label} className={`${s.done ? 'done' : ''}${(s as any).bad ? ' bad' : ''}`}>
            <span className="trf-step-dot">{s.done ? ((s as any).bad ? <XIcon size={12} /> : <CheckCircleIcon size={14} />) : null}</span>
            <div>
              <strong>{s.label}</strong>
              <span className="trf-muted">{s.done ? [fmtDateTime(s.at), s.by].filter(Boolean).join(' · ') || '—' : 'Pending'}</span>
            </div>
          </li>
        ))}
      </ol>

      {receiving && (
        <div className="trf-note">
          <InboxIcon size={16} /> Count what arrived. Change the quantity of anything short and say why — only what you enter is added to {t.toBranchName}.
        </div>
      )}
      {!receiving && incoming && t.status === 'in_transit' && (
        <div className="trf-note trf-note-warn">
          <AlertTriangleIcon size={16} /> This stock is on the way to your branch. It is added to your stock only after you receive it.
        </div>
      )}

      <div className="trf-detail">
        <div className="trf-table-wrap trf-lines">
          <table className="data-table trf-table">
            <thead>
              <tr>
                <th>Medicine</th>
                <th>Batch</th>
                <th>Expiry</th>
                <th className="num">Cost</th>
                <th className="num">Selling</th>
                <th className="num">MRP</th>
                <th className="num">Sent</th>
                <th className={receiving ? '' : 'num'}>Received</th>
                {!receiving && <th>Note</th>}
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const upp = packSize(l.unitsPerPack);
                const got = Number(l.receivedQtyMilli || 0);
                const short = isDone ? Number(l.qtyMilli) - got : 0;
                const r = rec[l.id];
                const err = recProblems.get(l.id);
                return (
                  <tr key={l.id} className={err ? 'trf-row-err' : ''}>
                    <td>
                      <strong className="trf-med">{l.itemName}</strong>
                      <span className="trf-muted trf-block">{[l.company, l.category].filter(Boolean).join(' · ') || '—'}</span>
                      {isDone && l.destProductName && (
                        <span className="trf-muted trf-block" style={{ fontSize: '11.5px', color: '#047857' }}>
                          → Destination: {l.destProductName}{l.destProductSku ? ` (${l.destProductSku})` : ''}
                        </span>
                      )}
                    </td>
                    <td className="mono">{l.batchNo || '—'}</td>
                    <td><span className={`trf-exp ${expiryTone(l.expiry)}`}>{fmtExpiry(l.expiry)}</span></td>
                    <td className="num">{l.costMinor ? rupees(Number(l.costMinor)) : '—'}</td>
                    <td className="num">{l.priceMinor ? rupees(Number(l.priceMinor)) : '—'}</td>
                    <td className="num">{l.mrpMinor ? rupees(Number(l.mrpMinor)) : '—'}</td>
                    <td className="num">{fmtQty(Number(l.qtyMilli), upp, l.unit)}</td>
                    {receiving && r ? (
                      <td>
                        <div className="trf-qty">
                          <input className="form-input" type="number" min={0} step={upp > 1 ? 1 : 'any'} value={r.packs}
                            onChange={(e) => setRec((x) => ({ ...x, [l.id]: { ...r, packs: e.target.value } }))}
                            aria-label={`Received ${upp > 1 ? 'strips' : 'quantity'} of ${l.itemName}`} />
                          <span className="trf-unit">{upp > 1 ? 'strips' : 'nos'}</span>
                          {upp > 1 && (
                            <>
                              <input className="form-input" type="number" min={0} max={upp - 1} value={r.loose} placeholder="0"
                                onChange={(e) => setRec((x) => ({ ...x, [l.id]: { ...r, loose: e.target.value } }))}
                                aria-label={`Received loose tablets of ${l.itemName}`} />
                              <span className="trf-unit">tabs</span>
                            </>
                          )}
                        </div>
                        {recMilli(l) < Number(l.qtyMilli) && (
                          <input className="form-input trf-reason" placeholder="Why short? e.g. damaged, missing" value={r.reason}
                            onChange={(e) => setRec((x) => ({ ...x, [l.id]: { ...r, reason: e.target.value } }))}
                            aria-label={`Reason ${l.itemName} is short`} />
                        )}
                        {err && <span className="trf-err">{err}</span>}
                      </td>
                    ) : (
                      <td className="num">
                        {isDone ? <span className={short > 0 ? 'trf-short' : 'trf-ok'}>{fmtQty(got, upp, l.unit)}</span> : <span className="trf-muted">—</span>}
                      </td>
                    )}
                    {!receiving && (
                      <td className="trf-small-text">
                        {short > 0 ? <span className="trf-short">Short {fmtQty(short, upp, l.unit)}{l.discrepancyReason ? ` — ${l.discrepancyReason}` : ''}</span> : ''}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {receiving && (
            <div className="trf-receive-bar">
              <button type="button" className="btn btn-secondary trf-btn" onClick={() => setReceiving(false)} disabled={Boolean(busy)}>Back</button>
              <button type="button" className="btn btn-primary trf-btn" disabled={recProblems.size > 0 || Boolean(busy) || previewLoading} onClick={() => void openReceiveConfirm()}>
                <CheckCircleIcon size={16} /> {previewLoading ? 'Checking products…' : busy === 'receive' ? 'Adding stock…' : 'Receive & add to stock'}
              </button>
            </div>
          )}
        </div>

        <aside className="trf-side">
          <h3 className="trf-side-title">Stock effect</h3>
          <div className="trf-effect">
            <div className={`trf-effect-row ${srcTotal ? 'minus' : 'idle'}`}>
              <span>{t.fromBranchName}</span>
              <strong>{srcTotal ? `${packs(srcTotal)} packs out` : t.status === 'draft' ? 'Not sent yet' : t.status === 'cancelled' && srcMoves.length ? 'Put back · net 0' : '—'}</strong>
            </div>
            <div className={`trf-effect-row ${dstTotal ? 'plus' : 'idle'}`}>
              <span>{t.toBranchName}</span>
              <strong>{dstTotal ? `+${packs(dstTotal)} packs in` : t.status === 'in_transit' ? 'On the way' : t.status === 'cancelled' ? 'Cancelled' : '—'}</strong>
            </div>
            {t.status === 'cancelled' && srcMoves.length > 0 && <p className="trf-muted trf-small-text">Sent stock was put back into its batches at {t.fromBranchName}.</p>}
            {isDone && dstTotal < sentTotal && <p className="trf-short trf-small-text">{packs(sentTotal - dstTotal)} packs short, recorded with a reason.</p>}
          </div>
          {lines.length > 0 && (srcMoves.length > 0 || dstMoves.length > 0) && (
            <table className="trf-effect-table">
              <thead><tr><th>Batch</th><th className="num">{t.fromBranchName}</th><th className="num">{t.toBranchName}</th></tr></thead>
              <tbody>
                {lines.map((l) => {
                  const out = moved(srcMoves, l);
                  const inn = moved(dstMoves, l);
                  return (
                    <tr key={l.id}>
                      <td>{l.itemName}<span className="trf-muted trf-block">{l.batchNo || 'no batch'}</span></td>
                      <td className={`num ${out < 0 ? 'trf-short' : out > 0 ? 'trf-ok' : ''}`}>{out ? fmtQty(out, l.unitsPerPack, l.unit) : '—'}</td>
                      <td className={`num ${inn > 0 ? 'trf-ok' : ''}`}>{inn ? `+${fmtQty(inn, l.unitsPerPack, l.unit)}` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <h4 className="trf-side-sub">By category</h4>
          <CategorySummary rows={categories} />
        </aside>
      </div>

      <ConfirmModal
        isOpen={ask === 'send'}
        title={`Send ${t.transferNumber}?`}
        variant="info"
        confirmText={busy === 'send' ? 'Sending…' : 'Send now'}
        message={<>The stock is deducted from <strong>{t.fromBranchName}</strong> now, batch by batch (earliest expiry first).</>}
        onConfirm={() => { if (!busy) void run('send'); }}
        onCancel={() => setAsk('')}
      />
      <ConfirmModal
        isOpen={ask === 'receive'}
        title={`Receive ${t.transferNumber}?`}
        variant="info"
        confirmText={busy === 'receive' ? 'Adding…' : 'Receive'}
        message={<>What you entered is added to <strong>{t.toBranchName}</strong> with the same batch, expiry and MRP. This cannot be undone.</>}
        onConfirm={() => { if (!busy) void run('receive'); }}
        onCancel={() => setAsk('')}
      />
      <ConfirmModal
        isOpen={ask === 'cancel'}
        title={`Cancel ${t.transferNumber}?`}
        variant="danger"
        confirmText={busy === 'cancel' ? 'Cancelling…' : 'Cancel transfer'}
        cancelText="Keep it"
        message={
          <>
            {t.status === 'in_transit'
              ? <>The stock that was sent goes back into its batches at <strong>{t.fromBranchName}</strong>.</>
              : <>This draft has not touched stock.</>}
            <input className="form-input trf-reason" placeholder="Reason (optional)" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </>
        }
        onConfirm={() => { if (!busy) void run('cancel'); }}
        onCancel={() => setAsk('')}
      />

      {preview && (
        <div className="um-modal-overlay" role="presentation" style={{ position: 'fixed', inset: 0, background: 'rgba(26, 24, 48, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="card" role="dialog" aria-modal="true" style={{ maxWidth: '720px', width: '100%', padding: '24px', background: '#fff', borderRadius: '14px', boxShadow: '0 20px 40px rgba(0,0,0,0.2)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>
                {preview.newItems.length} new product(s) for {preview.toBranchName}
              </h3>
              <button type="button" className="trf-icon-btn" onClick={() => setPreview(null)} disabled={Boolean(busy)} aria-label="Close">
                <XIcon size={16} />
              </button>
            </div>
            <p className="trf-muted" style={{ marginTop: 0, marginBottom: '12px', fontSize: '13.5px' }}>
              These products do not exist in <strong>{preview.toBranchName}</strong> yet. Review or edit their Cost, Selling Price, and MRP before creating them.
            </p>
            {preview.categoriesToCreate.length > 0 && (
              <div className="trf-note" style={{ marginBottom: '14px' }}>
                <PackageIcon size={16} />
                <span>
                  Categories that will be created:{' '}
                  <strong>
                    {preview.categoriesToCreate
                      .map((c) => (c.parentName ? `${c.parentName} → ${c.name}` : c.name))
                      .join(', ')}
                  </strong>
                </span>
              </div>
            )}
            <div style={{ overflowX: 'auto', marginBottom: '16px' }}>
              <table className="data-table trf-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="num">Cost (₹)</th>
                    <th className="num">Selling Price (₹)</th>
                    <th className="num">MRP (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.newItems.map((ni) => {
                    const row = newItemPrices[ni.lineId] || { cost: '0', price: '0', mrp: '0' };
                    const rowErr = newItemValidationErrors.get(ni.lineId);
                    return (
                      <tr key={ni.lineId} className={rowErr ? 'trf-row-err' : ''}>
                        <td>
                          <strong>{ni.itemName}</strong>
                          {(ni.sku || ni.categoryName) && (
                            <span className="trf-muted trf-block" style={{ fontSize: '12px' }}>
                              {[ni.sku, ni.parentCategoryName ? `${ni.parentCategoryName} → ${ni.categoryName}` : ni.categoryName].filter(Boolean).join(' · ')}
                            </span>
                          )}
                          {rowErr && <span className="trf-err">{rowErr}</span>}
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="form-input"
                            style={{ width: '96px', textAlign: 'right' }}
                            value={row.cost}
                            onChange={(e) => setNewItemPrices((p) => ({ ...p, [ni.lineId]: { ...row, cost: e.target.value } }))}
                            aria-label={`Cost for ${ni.itemName}`}
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="form-input"
                            style={{ width: '96px', textAlign: 'right' }}
                            value={row.price}
                            onChange={(e) => setNewItemPrices((p) => ({ ...p, [ni.lineId]: { ...row, price: e.target.value } }))}
                            aria-label={`Selling price for ${ni.itemName}`}
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className="form-input"
                            style={{ width: '96px', textAlign: 'right' }}
                            value={row.mrp}
                            onChange={(e) => setNewItemPrices((p) => ({ ...p, [ni.lineId]: { ...row, mrp: e.target.value } }))}
                            aria-label={`MRP for ${ni.itemName}`}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-secondary trf-btn" onClick={() => setPreview(null)} disabled={Boolean(busy)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary trf-btn"
                disabled={newItemValidationErrors.size > 0 || Boolean(busy)}
                onClick={() => {
                  const confirmed = preview.newItems.map((ni) => {
                    const row = newItemPrices[ni.lineId] || { cost: '0', price: '0', mrp: '0' };
                    return {
                      lineId: ni.lineId,
                      costMinor: Math.round(Number(row.cost || 0) * 100),
                      priceMinor: Math.round(Number(row.price || 0) * 100),
                      mrpMinor: Math.round(Number(row.mrp || 0) * 100),
                    };
                  });
                  void run('receive', confirmed);
                }}
              >
                <CheckCircleIcon size={16} /> {busy === 'receive' ? 'Creating & Receiving…' : 'Create Products & Receive Stock'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Print: a transfer note to send with the stock ──────────────────────────────────────────────────────────────

function printTransfer(t: StockTransfer, lines: StockTransferLine[]) {
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const rows = lines
    .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.itemName)}<br><small>${esc([l.company, l.category].filter(Boolean).join(' · '))}</small></td>
      <td>${esc(l.batchNo || '—')}</td><td>${esc(fmtExpiry(l.expiry))}</td><td class="n">${l.mrpMinor ? esc(rupees(Number(l.mrpMinor))) : '—'}</td>
      <td class="n">${esc(fmtQty(Number(l.qtyMilli), l.unitsPerPack, l.unit))}</td><td class="n"></td></tr>`)
    .join('');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(t.transferNumber)}</title>
  <style>body{font:12px system-ui,sans-serif;margin:24px;color:#222}h1{font-size:18px;margin:0}table{width:100%;border-collapse:collapse;margin-top:14px}
  th,td{border:1px solid #bbb;padding:5px 6px;text-align:left;vertical-align:top}th{background:#f2f2f2}.n{text-align:right}small{color:#666}
  .meta{display:flex;justify-content:space-between;margin-top:8px}.sign{display:flex;justify-content:space-between;margin-top:48px}</style></head>
  <body><h1>Stock Transfer Note — ${esc(t.transferNumber)}</h1>
  <div class="meta"><div><b>From:</b> ${esc(t.fromBranchName)}<br><b>To:</b> ${esc(t.toBranchName)}</div>
  <div><b>Date:</b> ${esc(fmtDate(t.transferDate))}<br><b>Status:</b> ${esc(STATUS[t.status]?.label ?? t.status)}</div></div>
  ${t.notes ? `<p><b>Note:</b> ${esc(t.notes)}</p>` : ''}
  <table><thead><tr><th>#</th><th>Medicine</th><th>Batch</th><th>Exp</th><th class="n">MRP</th><th class="n">Qty sent</th><th class="n">Qty received</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="sign"><div>Sent by: ____________________</div><div>Received by: ____________________</div></div>
  <script>window.onload=function(){window.print()}</script></body></html>`;
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return;
  w.document.write(html);
  w.document.close();
}

export default StockTransferView;
