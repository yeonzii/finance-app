import { useState, useEffect, useCallback } from 'react';
import { getAssetItems, getAssetValues, saveAssetValue, getAllCodes, getTransactions } from '../api';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const fmt = (n) => n != null && n !== '' ? Number(n).toLocaleString('ko-KR') : '';
const NO_SUBTOTAL = ['CD2230', 'CD3410']; // 소계 제외 그룹 (대출상환, 미래에셋)

const TYPES = [
  { key: 'INCOME',  label: '소득', color: '#2e7d32', bg: '#e8f5e9' },
  { key: 'EXPENSE', label: '지출', color: '#c62828', bg: '#ffebee' },
  { key: 'ASSET',   label: '자산', color: '#283593', bg: '#e8eaf6' },
];

// 인라인 금액 입력 셀 (콤마 표시, blur/Enter 시 저장) — 자산(ASSET) 행 전용
function CellInput({ value, onCommit }) {
  const [display, setDisplay] = useState(value != null ? Number(value).toLocaleString('ko-KR') : '');
  useEffect(() => {
    setDisplay(value != null ? Number(value).toLocaleString('ko-KR') : '');
  }, [value]);

  return (
    <input
      type="text"
      inputMode="numeric"
      value={display}
      onChange={e => {
        const raw = e.target.value.replace(/[^0-9]/g, '');
        setDisplay(raw ? Number(raw).toLocaleString('ko-KR') : '');
      }}
      onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
      style={{
        width: '100%', border: '1px solid transparent', background: 'transparent',
        textAlign: 'right', padding: '4px 6px', borderRadius: 4, font: 'inherit',
      }}
      onFocus={e => { e.target.style.border = '1px solid #3949ab'; e.target.style.background = '#fff'; e.target.select(); }}
      onBlur={e => {
        e.target.style.border = '1px solid transparent';
        e.target.style.background = 'transparent';
        const raw = display.replace(/[^0-9]/g, '');
        onCommit(raw === '' ? null : +raw);
      }}
    />
  );
}

export default function AssetsPage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [items, setItems] = useState([]);
  const [codes, setCodes] = useState([]);
  const [values, setValues] = useState([]); // ASSET 행 수동 입력값
  const [txs, setTxs] = useState([]);        // 거래내역 (소득/지출 자동계산용)
  const [cfData, setCfData] = useState(null); // 현금흐름 패널용 (실제 오늘 기준)
  const [loanMoved, setLoanMoved] = useState(false); // 대출금 상환통장 이체 완료 여부

  useEffect(() => {
    getAssetItems().then(all => setItems(all.filter(i => i.hiddenYn !== 'Y'))); // 숨김 항목 제외
    getAllCodes().then(all => setCodes(all.filter(c => c.delYn === 'N')));
  }, []);

  const loadValues = useCallback(() => getAssetValues(year).then(setValues), [year]);
  useEffect(() => { loadValues(); }, [loadValues]);

  // 소득·지출 모두 같은 년월 거래를 사용 (카드값도 소비월 = 당월 기준)
  useEffect(() => {
    getTransactions(year)
      .then(a => setTxs(a || []))
      .catch(() => setTxs([]));
  }, [year]);

  // 현금흐름 패널용 데이터: 연도 선택과 무관하게 '실제 오늘' 기준으로 적재
  const loadCf = useCallback(() => {
    const t = new Date();
    const cy = t.getFullYear(), cm = t.getMonth() + 1, cd = t.getDate();
    const pm = cm === 1 ? 12 : cm - 1;
    const pmy = cm === 1 ? cy - 1 : cy;
    Promise.all([
      getAssetValues(cy),
      getTransactions(cy),
      pmy === cy ? Promise.resolve(null) : getTransactions(pmy),
    ]).then(([vals, txCur, txPrevY]) => {
      setCfData({ cy, cm, cd, pm, pmy, vals: vals || [], txCur: txCur || [], txPrev: (pmy === cy ? txCur : txPrevY) || [] });
      setLoanMoved(localStorage.getItem(`cf-loanMoved-${cy}-${cm}`) === '1');
    }).catch(() => setCfData(null));
  }, []);
  useEffect(() => { loadCf(); }, [loadCf]);

  // 대출금을 상환통장으로 이미 옮겼는지 토글 (월별 localStorage 저장) → 차액에서 제외
  const toggleLoanMoved = () => {
    if (!cfData) return;
    const nv = !loanMoved;
    setLoanMoved(nv);
    localStorage.setItem(`cf-loanMoved-${cfData.cy}-${cfData.cm}`, nv ? '1' : '0');
  };

  const nameById = (cdId) => codes.find(c => c.cdId === cdId)?.cdNm ?? cdId ?? '-';

  // txCode가 ancCode(구성항목 코드)와 같거나 그 하위인지
  const inSubtree = (txCode, ancCode) => {
    let c = txCode;
    for (let i = 0; i < 8 && c; i++) {
      if (c === ancCode) return true;
      c = codes.find(x => x.cdId === c)?.parentCdId;
    }
    return false;
  };

  // 거래 합계: 특정 항목코드 × (년,월)
  const txSum = (codeId, ty, tm) =>
    txs.filter(t => t.year === ty && t.month === tm && inSubtree(t.subcategoryCode, codeId))
       .reduce((s, t) => s + (t.amount || 0), 0);

  // ASSET 수동값 맵
  const valueMap = {};
  values.forEach(v => { valueMap[`${v.assetItemId}-${v.month}`] = v.amount; });

  // 항목×월 값: 소득/지출은 거래에서 자동계산, 자산은 수동값
  const getVal = (item, month) => {
    if (item.assetType === 'INCOME') {
      return txSum(item.codeId, year, month); // 같은 년월
    }
    if (item.assetType === 'EXPENSE') {
      // 지출: 카드값 포함 모두 당월 거래 (카드값은 소비월에 입력)
      return txSum(item.codeId, year, month);
    }
    return valueMap[`${item.id}-${month}`];    // ASSET: 수동
  };

  const itemsOf = (typeKey) =>
    items.filter(i => i.assetType === typeKey)
         .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id);
  const typeMonthTotal = (typeKey, month) =>
    itemsOf(typeKey).reduce((s, i) => s + (getVal(i, month) || 0), 0);
  const itemYearTotal = (item) =>
    MONTHS.reduce((s, m) => s + (getVal(item, m) || 0), 0);

  const commitValue = async (item, month, amount) => {
    const cur = getVal(item, month) ?? null;
    if (cur === amount) return;
    await saveAssetValue({ assetItemId: item.id, year, month, amount });
    loadValues();
    loadCf();
  };

  // ── 자산 증감 ────────────────────────────────────
  const UP = '#2196f3';   // 증가: 밝은 파랑
  const DOWN = '#b71c1c'; // 감소: 어두운 빨강
  const changeColor = (v) => v > 0 ? UP : v < 0 ? DOWN : '#999';
  const fmtSigned = (v) => (v > 0 ? '+' : '') + Number(v).toLocaleString('ko-KR');
  const assetMonthTotal = (m) => typeMonthTotal('ASSET', m);
  // 자산 데이터가 있는 마지막 월 (1월 대비 증감 기준)
  const lastAssetMonth = (() => {
    for (let m = 12; m >= 1; m--) if (assetMonthTotal(m) !== 0) return m;
    return 1;
  })();
  const ytdAssetChange = assetMonthTotal(lastAssetMonth) - assetMonthTotal(1);

  // ── 분류(상위)별 그룹 ────────────────────────────
  const parentCdOf = (codeId) => codes.find(c => c.cdId === codeId)?.parentCdId ?? '_';
  // 소득은 그룹소계 없음 / 지출·자산은 상위코드별 그룹 + 소계
  const buildGroups = (typeKey, list) => {
    if (typeKey === 'INCOME') return [{ key: '_inc', label: null, items: list, subtotal: false }];
    const order = [];
    const map = new Map();
    list.forEach(it => {
      const pc = parentCdOf(it.codeId);
      if (!map.has(pc)) { map.set(pc, []); order.push(pc); }
      map.get(pc).push(it);
    });
    return order.map(pc => ({ key: pc, label: nameById(pc), items: map.get(pc), subtotal: !NO_SUBTOTAL.includes(pc) }));
  };
  const groupMonthTotal = (group, m) => group.items.reduce((s, it) => s + (getVal(it, m) || 0), 0);
  const groupYearTotal = (group) => group.items.reduce((s, it) => s + itemYearTotal(it), 0);

  const activeTypes = TYPES
    .map(t => {
      const list = itemsOf(t.key);
      const groups = buildGroups(t.key, list);
      const colCount = groups.reduce((s, g) => s + g.items.length + (g.subtotal ? 1 : 0), 0) + 1;
      return { ...t, list, groups, colCount };
    })
    .filter(t => t.list.length > 0);

  const hasItems = items.length > 0;

  // ── IRP 현금화 가능액 (중도인출 세금 차감) ──────────
  // IRP(CD3412)는 중도인출 시 기타소득세 16.5%가 붙어, 실제 현금화 가능액 = 잔액 × 83.5%.
  const IRP_CODE = 'CD3412', IRP_TAX = 0.165;
  const curYear = now.getFullYear(), curMonth = now.getMonth() + 1;
  const irpItem = itemsOf('ASSET').find(it => it.codeId === IRP_CODE);
  const cashVal = (it, m) =>
    it.codeId === IRP_CODE ? Math.round((getVal(it, m) || 0) * (1 - IRP_TAX)) : (getVal(it, m) || 0);
  const cashGroupTotal = (g, m) => g.items.reduce((s, it) => s + cashVal(it, m), 0);
  const cashAssetTotal = (m) => itemsOf('ASSET').reduce((s, it) => s + cashVal(it, m), 0);
  // 선택연도가 올해이고 이번 달 IRP 값이 있을 때만 '현금화 기준' 행 표시
  const showCashRow = !!irpItem && year === curYear && (getVal(irpItem, curMonth) || 0) !== 0;

  // ── 현금 흐름 패널: 이번 달 앞으로 통장에서 빠질 돈 (오늘 날짜 반영) ──
  // 카드값은 매달 12일에 '전월분'이 빠지고, 대출상환은 매달 27일에 '당월분'이 빠진다.
  const BANK_GRP = 'CD3300';                       // 은행 그룹
  const CARD_ROOT = 'CD2210', LOAN_ROOT = 'CD2230'; // 카드값 / 대출상환
  const CARD_DAY = 12, LOAN_DAY = 27, PAY_DAY = 21;  // 카드결제·대출상환·급여일
  const renderCashflow = () => {
    if (!cfData || codes.length === 0) return null;
    const { cy, cm, cd, pm, pmy, vals, txCur, txPrev } = cfData;
    const bankItems = itemsOf('ASSET').filter(it => parentCdOf(it.codeId) === BANK_GRP);
    if (bankItems.length === 0) return null;

    // 은행 가용현금: 당월 소계, 없으면 당월 이하 가장 최근 입력월
    const vmap = {};
    vals.forEach(v => { vmap[`${v.assetItemId}-${v.month}`] = v.amount; });
    const bankSub = (m) => bankItems.reduce((s, it) => s + (vmap[`${it.id}-${m}`] || 0), 0);
    let bankMonth = cm, bankAvail = bankSub(cm);
    if (bankAvail === 0) {
      for (let m = cm; m >= 1; m--) { if (bankSub(m) !== 0) { bankMonth = m; bankAvail = bankSub(m); break; } }
    }

    const sumTx = (list, root, y, m) =>
      (list || []).filter(t => t.year === y && t.month === m && inSubtree(t.subcategoryCode, root))
                  .reduce((s, t) => s + (t.amount || 0), 0);
    // 카드값: 12일에 전월분이 빠짐. 12일이 지나면 전월분은 결제완료 → 당월분(다음달 12일 결제)을 활성화
    const cardSettled = cd > CARD_DAY;
    const nm = cm === 12 ? 1 : cm + 1;
    const cardAmt = cardSettled
      ? sumTx(txCur, CARD_ROOT, cy, cm)    // 당월분 (다음달 12일 결제)
      : sumTx(txPrev, CARD_ROOT, pmy, pm); // 전월분 (이번달 12일 결제)
    const cardMonth = cardSettled ? cm : pm;   // 어느 달 소비분인지
    const cardDueMonth = cardSettled ? nm : cm; // 빠지는 달
    const loanAmt = sumTx(txCur, LOAN_ROOT, cy, cm);   // 27일에 빠질 당월 대출상환
    // 대출상환은 급여(21일)가 들어온 뒤부터 당월 상환(27일) 전까지만 현금흐름에 반영. 단, 이미 상환통장으로 옮겼으면 제외
    const loanPending = cd >= PAY_DAY && cd <= LOAN_DAY && !loanMoved;
    const loanBeforePay = cd < PAY_DAY; // 아직 급여 전 → 반영 보류
    const pendingTotal = cardAmt + (loanPending ? loanAmt : 0);
    const diff = bankAvail - pendingTotal;
    const ok = diff >= 0;
    const loanNote = loanMoved ? '(이체완료)'
      : loanBeforePay ? `(급여 ${PAY_DAY}일 후)`
      : cd > LOAN_DAY ? '(결제완료)' : null;
    const loanActive = loanPending;
    const showLoanBtn = loanAmt > 0 && cd <= LOAN_DAY && !loanBeforePay; // 급여 후~상환일 전: 이체 토글 노출

    // 가로 흐름용 세그먼트: 라벨(위) + 금액(아래)
    const seg = (due, label, amt, { active = true, minus = false, note, color = '#333', strong = false } = {}) => (
      <div style={{ minWidth: 120, opacity: active ? 1 : 0.5 }}>
        <div style={{ fontSize: 11, color: '#888', whiteSpace: 'nowrap' }}>
          {due && <span style={{ marginRight: 4 }}>{due}</span>}{label}
          {note && <span style={{ marginLeft: 4 }}>{note}</span>}
        </div>
        <div style={{ fontSize: strong ? 18 : 16, fontWeight: strong ? 800 : 700, color, whiteSpace: 'nowrap' }}>
          {minus ? '− ' : ''}{strong ? fmtSigned(amt) : fmt(amt)}원
        </div>
      </div>
    );
    const op = (s) => <div style={{ fontSize: 20, color: '#bbb', fontWeight: 700, padding: '0 2px', alignSelf: 'center' }}>{s}</div>;

    return (
      <div style={{ border: '1px solid #e0e0e0', borderRadius: 10, padding: '12px 16px', marginBottom: 16, background: '#fafbff' }}>
        <div style={{ fontWeight: 700, marginBottom: 10 }}>💵 이번 달 현금 흐름
          <span style={{ fontWeight: 400, fontSize: 12, color: '#888', marginLeft: 6 }}>{cm}/{cd} 기준 · 앞으로 통장에서 빠질 돈</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '8px 14px', paddingBottom: showLoanBtn ? 26 : 0 }}>
          {seg(null, `은행 가용현금 (${bankMonth}월)`, bankAvail, { color: '#283593' })}
          {op('−')}
          {seg(`${cardDueMonth}/${CARD_DAY}`, `카드값 (${cardMonth}월분)`, cardAmt, { active: true })}
          {op('−')}
          {/* 대출상환: 세그먼트 높이는 그대로 두고 토글만 아래에 띄워 '−' 위치 유지 */}
          <div style={{ position: 'relative' }}>
            {seg(`${cm}/${LOAN_DAY}`, '대출상환', loanAmt, { active: loanActive, note: loanNote })}
            {showLoanBtn && (
              <button type="button" onClick={toggleLoanMoved}
                style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4,
                         fontSize: 11, padding: '2px 8px', borderRadius: 8, cursor: 'pointer',
                         border: `1px solid ${loanMoved ? '#2e7d32' : '#bbb'}`,
                         background: loanMoved ? '#e8f5e9' : '#fff',
                         color: loanMoved ? '#2e7d32' : '#666', whiteSpace: 'nowrap' }}>
                {loanMoved ? '✓ 상환통장 이체완료' : '상환통장에 옮겼어요'}
              </button>
            )}
          </div>
          {op('=')}
          <div style={{ alignSelf: 'center', display: 'flex', alignItems: 'center', gap: 8 }}>
            {seg(null, '차액', diff, { strong: true, color: ok ? '#2e7d32' : '#c62828' })}
            <span style={{ alignSelf: 'flex-end', fontSize: 12, padding: '2px 8px', borderRadius: 10, background: ok ? '#e8f5e9' : '#ffebee', color: ok ? '#2e7d32' : '#c62828', fontWeight: 700 }}>
              {ok ? '여유' : '부족'}
            </span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div>
      <div className="page-header">
        <h2>자산 현황</h2>
        <div className="selector">
          <select value={year} onChange={e => setYear(+e.target.value)}>
            {[2024, 2025, 2026, 2027].map(y => <option key={y}>{y}</option>)}
          </select>
          <span>년</span>
        </div>
      </div>

      <div style={{ fontSize: 12, color: '#888', marginBottom: 12 }}>
        💡 <b>소득·지출</b> 행은 소득/지출 내역에서 자동 계산돼요 (모두 같은 달 기준 · 카드값은 소비한 달에 입력). <b>자산</b> 행만 셀에 직접 입력합니다.
      </div>

      {renderCashflow()}

      {!hasItems ? (
        <div className="table-wrap"><div className="empty-state" style={{ padding: 40 }}>
          구성된 자산 항목이 없어요. <b>자산 항목 구성</b> 탭에서 먼저 항목을 추가하세요.
        </div></div>
      ) : (
        <div className="table-wrap" style={{ overflowX: 'auto' }}>
          <table style={{ width: 'max-content', minWidth: '100%' }}>
            <thead>
              {/* 1단: 타입 */}
              <tr>
                <th rowSpan={3} style={{ position: 'sticky', left: 0, background: '#e8eaf6', width: 56, minWidth: 56, textAlign: 'center' }}>월</th>
                {activeTypes.map(t => (
                  <th key={t.key} colSpan={t.colCount}
                      style={{ textAlign: 'center', color: t.color, background: t.bg }}>
                    {t.label}{t.key !== 'ASSET' && <span style={{ fontWeight: 400, fontSize: 11 }}> (자동)</span>}
                  </th>
                ))}
                <th rowSpan={3} style={{ textAlign: 'center', width: 96, minWidth: 96, background: '#fff8e1' }}>수지<br/>(소득-지출)</th>
              </tr>
              {/* 2단: 분류(상위) + 타입합계 */}
              <tr>
                {activeTypes.flatMap(t => {
                  const cells = [];
                  if (t.key === 'INCOME') {
                    cells.push(<th key={`${t.key}-sp`} colSpan={t.list.length} style={{ background: t.bg }}></th>);
                  } else {
                    t.groups.forEach(g => cells.push(
                      <th key={`${t.key}-${g.key}-g`} colSpan={g.items.length + (g.subtotal ? 1 : 0)}
                          style={{ textAlign: 'center', color: t.color, background: t.bg, fontSize: 12 }}>{g.label}</th>
                    ));
                  }
                  cells.push(
                    <th key={`${t.key}-sum`} rowSpan={2}
                        style={{ textAlign: 'center', width: t.key === 'ASSET' ? 160 : 96, minWidth: t.key === 'ASSET' ? 160 : 96, color: t.color, background: t.bg }}>
                      {t.label}합계{t.key === 'ASSET' && <span style={{ fontWeight: 400, fontSize: 11 }}> (전월비)</span>}
                    </th>
                  );
                  return cells;
                })}
              </tr>
              {/* 3단: 항목명 + 그룹소계 */}
              <tr>
                {activeTypes.flatMap(t => {
                  const cells = [];
                  t.groups.forEach(g => {
                    g.items.forEach(it => cells.push(
                      <th key={it.id} style={{ textAlign: 'center', width: 96, minWidth: 96 }}>{nameById(it.codeId)}</th>
                    ));
                    if (g.subtotal) cells.push(
                      <th key={`${t.key}-${g.key}-st`} style={{ textAlign: 'center', width: 96, minWidth: 96, color: t.color, background: t.bg }}>{g.label} 소계</th>
                    );
                  });
                  return cells;
                })}
              </tr>
            </thead>
            <tbody>
              {MONTHS.map(m => {
                const net = typeMonthTotal('INCOME', m) - typeMonthTotal('EXPENSE', m);
                return (
                  <tr key={m}>
                    <td style={{ position: 'sticky', left: 0, background: '#fff', fontWeight: 600, textAlign: 'center' }}>{m}월</td>
                    {activeTypes.flatMap(t => {
                      const cells = [];
                      t.groups.forEach(g => {
                        g.items.forEach(it => cells.push(
                          <td key={it.id} style={{ padding: t.key === 'ASSET' ? 2 : '8px 6px', textAlign: 'right', background: t.key === 'ASSET' ? undefined : '#fcfcfc' }}>
                            {t.key === 'ASSET'
                              ? <CellInput value={getVal(it, m)} onCommit={(amt) => commitValue(it, m, amt)} />
                              : <span style={{ color: getVal(it, m) ? '#333' : '#ccc' }}>{getVal(it, m) ? fmt(getVal(it, m)) : '·'}</span>}
                          </td>
                        ));
                        if (g.subtotal) cells.push(
                          <td key={`${t.key}-${g.key}-st`} style={{ textAlign: 'right', fontWeight: 600, color: t.color, background: t.bg }}>
                            {fmt(groupMonthTotal(g, m)) || '·'}
                          </td>
                        );
                      });
                      cells.push(
                        <td key={`${t.key}-sum`} style={{ textAlign: 'right', fontWeight: 700, color: t.color, background: t.bg, whiteSpace: 'nowrap' }}>
                          {fmt(typeMonthTotal(t.key, m)) || '·'}
                          {t.key === 'ASSET' && m > 1 && assetMonthTotal(m) !== 0 && assetMonthTotal(m - 1) !== 0 && (
                            <span style={{ marginLeft: 5, fontSize: 11, fontWeight: 600, color: changeColor(assetMonthTotal(m) - assetMonthTotal(m - 1)) }}>
                              ({fmtSigned(assetMonthTotal(m) - assetMonthTotal(m - 1))})
                            </span>
                          )}
                        </td>
                      );
                      return cells;
                    })}
                    <td style={{ textAlign: 'right', fontWeight: 600, background: '#fff8e1', color: net >= 0 ? '#2e7d32' : '#c62828' }}>
                      {fmt(net) || '·'}
                    </td>
                  </tr>
                );
              })}

              {/* 이번 달 현금화 기준 행 (IRP 세금 16.5% 차감 반영) */}
              {showCashRow && (
                <tr style={{ background: '#f1f8e9', borderTop: '1px dashed #9ccc65' }}>
                  <td style={{ position: 'sticky', left: 0, background: '#f1f8e9', fontWeight: 600, textAlign: 'center', fontSize: 12, lineHeight: 1.2 }}>
                    {curMonth}월<br/><span style={{ fontSize: 10, color: '#558b2f' }}>현금화</span>
                  </td>
                  {activeTypes.flatMap(t => {
                    const isAsset = t.key === 'ASSET';
                    const cells = [];
                    t.groups.forEach(g => {
                      g.items.forEach(it => cells.push(
                        <td key={it.id}
                            title={it.codeId === IRP_CODE ? 'IRP 중도인출 세금 16.5% 차감 후 실수령액' : undefined}
                            style={{ textAlign: 'right', fontSize: 12, color: isAsset ? (it.codeId === IRP_CODE ? '#2e7d32' : '#555') : '#ccc' }}>
                          {isAsset ? (fmt(cashVal(it, curMonth)) || '·') : ''}
                        </td>
                      ));
                      if (g.subtotal) cells.push(
                        <td key={`${t.key}-${g.key}-st`} style={{ textAlign: 'right', fontWeight: 600, fontSize: 12, color: t.color, background: t.bg }}>
                          {isAsset ? (fmt(cashGroupTotal(g, curMonth)) || '·') : ''}
                        </td>
                      );
                    });
                    cells.push(
                      <td key={`${t.key}-sum`} title={isAsset ? 'IRP 세금 차감 반영 자산합계' : undefined}
                          style={{ textAlign: 'right', fontWeight: 700, fontSize: 12, color: isAsset ? '#2e7d32' : t.color, background: isAsset ? '#e8f5e9' : t.bg, whiteSpace: 'nowrap' }}>
                        {isAsset ? fmt(cashAssetTotal(curMonth)) : ''}
                      </td>
                    );
                    return cells;
                  })}
                  <td style={{ background: '#f1f8e9' }}></td>
                </tr>
              )}

              {/* 합계 행 (자산은 연간합계 대신 1월 대비 증감) */}
              <tr className="summary-row" style={{ borderTop: '2px solid #999' }}>
                <td style={{ position: 'sticky', left: 0, background: '#f5f5f5', fontWeight: 700, textAlign: 'center' }}>합계</td>
                {activeTypes.flatMap(t => {
                  const isAsset = t.key === 'ASSET';
                  const cells = [];
                  t.groups.forEach(g => {
                    g.items.forEach(it => cells.push(
                      <td key={it.id} style={{ textAlign: 'right', fontWeight: 600 }}>
                        {isAsset ? '' : fmt(itemYearTotal(it))}
                      </td>
                    ));
                    if (g.subtotal) cells.push(
                      <td key={`${t.key}-${g.key}-st`} style={{ textAlign: 'right', fontWeight: 700, color: t.color, background: t.bg }}>
                        {isAsset ? '' : fmt(groupYearTotal(g))}
                      </td>
                    );
                  });
                  cells.push(
                    <td key={`${t.key}-sum`} title={isAsset ? '1월 대비 증감액' : ''}
                        style={{ textAlign: 'right', fontWeight: 700, color: isAsset ? changeColor(ytdAssetChange) : t.color, background: t.bg, whiteSpace: 'nowrap' }}>
                      {isAsset ? `${fmtSigned(ytdAssetChange)}` : fmt(MONTHS.reduce((s, m) => s + typeMonthTotal(t.key, m), 0))}
                    </td>
                  );
                  return cells;
                })}
                <td style={{ textAlign: 'right', fontWeight: 700, background: '#fff3c4' }}>
                  {fmt(MONTHS.reduce((s, m) => s + typeMonthTotal('INCOME', m) - typeMonthTotal('EXPENSE', m), 0))}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
