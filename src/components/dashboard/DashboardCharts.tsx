import React, { useMemo, useState } from 'react';
import type { ExpenseCategory } from '../../types';
import type {
  SalesCurvePoint,
  TopSoldProductRow,
} from '../../utils/dashboardEngine';
import type {
  ExpenseCategoryBreakdownRow,
  SiteFinancialPerformance,
} from '../../utils/financeEngine';
import { formatFCFA } from '../../services/firebaseService';

function formatCompactFCFA(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(1).replace('.0', '')} M`;
  }
  if (abs >= 1_000) {
    return `${Math.round(val / 1_000)} k`;
  }
  return String(Math.round(val));
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/* ============================================================================
   1. COURBE DES VENTES (Area / Line SVG interactive)
   ============================================================================ */
interface SalesCurveChartProps {
  data: SalesCurvePoint[];
  showMargin?: boolean;
}

export const SalesCurveChart: React.FC<SalesCurveChartProps> = ({
  data,
  showMargin = false,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const hasAnySales = useMemo(
    () => data.some((d) => d.revenue > 0 || d.salesCount > 0),
    [data]
  );

  const width = 680;
  const height = 240;
  const padLeft = 54;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxY = useMemo(() => {
    const maxVal = data.reduce((m, d) => Math.max(m, d.revenue), 0);
    if (maxVal <= 0) return 100000;
    const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)));
    return Math.ceil((maxVal * 1.15) / magnitude) * magnitude;
  }, [data]);

  const coords = useMemo(() => {
    if (data.length === 0) return [];
    return data.map((d, idx) => {
      const x =
        data.length === 1
          ? padLeft + plotW / 2
          : padLeft + (idx / (data.length - 1)) * plotW;
      const yRev = padTop + plotH - (d.revenue / maxY) * plotH;
      const yMargin =
        padTop + plotH - (Math.max(0, d.grossMargin) / maxY) * plotH;
      return { x, yRev, yMargin, point: d };
    });
  }, [data, maxY, plotW, plotH]);

  const linePath = useMemo(
    () => buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yRev }))),
    [coords]
  );

  const areaPath = useMemo(() => {
    if (coords.length === 0) return '';
    const baseLineY = padTop + plotH;
    const first = coords[0];
    const last = coords[coords.length - 1];
    return `${linePath} L ${last.x.toFixed(1)} ${baseLineY} L ${first.x.toFixed(1)} ${baseLineY} Z`;
  }, [coords, linePath, plotH]);

  const marginPath = useMemo(() => {
    if (!showMargin || coords.length === 0) return '';
    return buildSmoothPath(coords.map((c) => ({ x: c.x, y: c.yMargin })));
  }, [coords, showMargin]);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const labelStep = Math.max(1, Math.ceil(coords.length / 8));
  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : null;

  if (!hasAnySales) {
    return (
      <div className="h-60 flex flex-col items-center justify-center text-center bg-slate-50/70 rounded-xl border border-dashed border-slate-200 px-4">
        <p className="text-sm font-semibold text-slate-700">
          Aucune vente enregistrée sur la période sélectionnée
        </p>
        <p className="text-xs text-slate-500 mt-1">
          La courbe des ventes se mettra à jour automatiquement dès qu’une vente est validée.
        </p>
      </div>
    );
  }

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-60 overflow-visible"
        role="img"
        aria-label="Courbe des ventes en FCFA"
      >
        <defs>
          <linearGradient id="salesAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1d4ed8" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#1d4ed8" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Grille horizontale */}
        {yTicks.map((ratio) => {
          const yVal = padTop + plotH - ratio * plotH;
          const tickAmount = Math.round(maxY * ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={yVal}
                x2={width - padRight}
                y2={yVal}
                stroke="#e2e8f0"
                strokeDasharray={ratio === 0 ? undefined : '4 4'}
                strokeWidth={1}
              />
              <text
                x={padLeft - 8}
                y={yVal + 4}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono tabular-nums"
              >
                {formatCompactFCFA(tickAmount)}
              </text>
            </g>
          );
        })}

        {/* Aire sous courbe */}
        {areaPath && <path d={areaPath} fill="url(#salesAreaGrad)" />}

        {/* Courbe marge (optionnelle pour Admin/Manager) */}
        {showMargin && marginPath && (
          <path
            d={marginPath}
            fill="none"
            stroke="#10b981"
            strokeWidth={2}
            strokeDasharray="5 4"
          />
        )}

        {/* Courbe principale CA */}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#1d4ed8"
            strokeWidth={2.75}
            strokeLinecap="round"
          />
        )}

        {/* Ligne guide au survol */}
        {hovered && (
          <line
            x1={hovered.x}
            y1={padTop}
            x2={hovered.x}
            y2={padTop + plotH}
            stroke="#94a3b8"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}

        {/* Points et labels X */}
        {coords.map((c, idx) => {
          const isHovered = hoveredIdx === idx;
          const showLabel =
            idx === 0 || idx === coords.length - 1 || idx % labelStep === 0;
          const colW =
            coords.length > 1 ? plotW / (coords.length - 1) : plotW;

          return (
            <g key={c.point.key}>
              {showLabel && (
                <text
                  x={c.x}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {c.point.label}
                </text>
              )}

              {(c.point.revenue > 0 || isHovered || coords.length <= 14) && (
                <circle
                  cx={c.x}
                  cy={c.yRev}
                  r={isHovered ? 5.5 : 3.2}
                  className="transition-all duration-150"
                  fill={isHovered ? '#dc2626' : '#1d4ed8'}
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              )}

              {/* Zone interactive invisible large */}
              <rect
                x={c.x - Math.max(12, colW / 2)}
                y={padTop}
                width={Math.max(24, colW)}
                height={plotH + 20}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            </g>
          );
        })}
      </svg>

      {/* Info-bulle flottante */}
      {hovered && (
        <div
          className="pointer-events-none absolute top-2 right-3 bg-slate-900 text-white rounded-xl px-3.5 py-2.5 shadow-lg border border-slate-700 text-xs z-10 min-w-[190px]"
        >
          <p className="font-bold text-slate-200 border-b border-slate-700 pb-1 mb-1.5">
            {hovered.point.fullLabel}
          </p>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-400">Chiffre d’affaires</span>
              <span className="font-mono font-bold tabular-nums text-white">
                {formatFCFA(hovered.point.revenue)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-400">Ventes validées</span>
              <span className="font-mono font-bold tabular-nums text-sky-300">
                {hovered.point.salesCount}
              </span>
            </div>
            {showMargin && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-400">Marge commerciale</span>
                <span className="font-mono font-bold tabular-nums text-emerald-400">
                  {formatFCFA(hovered.point.grossMargin)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Légende compacte */}
      <div className="flex items-center justify-end gap-5 mt-2 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-blue-700 inline-block rounded" />
          Chiffre d’affaires (FCFA)
        </span>
        {showMargin && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 border-t-2 border-dashed border-emerald-500 inline-block" />
            Marge commerciale
          </span>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
   2. HISTOGRAMME COMPARATIF DES BOUTIQUES (Admin/Manager)
   ============================================================================ */
interface BoutiqueComparisonHistogramProps {
  sites: SiteFinancialPerformance[];
}

export const BoutiqueComparisonHistogram: React.FC<BoutiqueComparisonHistogramProps> = ({
  sites,
}) => {
  const [includeDepot, setIncludeDepot] = useState<boolean>(true);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const displayedSites = useMemo(() => {
    if (includeDepot) return sites;
    return sites.filter((s) => s.type === 'BOUTIQUE');
  }, [sites, includeDepot]);

  const maxVal = useMemo(() => {
    const peak = displayedSites.reduce(
      (m, s) => Math.max(m, s.revenue, s.grossMargin, s.expensesTotal),
      0
    );
    return peak > 0 ? peak : 100000;
  }, [displayedSites]);

  const hasData = displayedSites.some(
    (s) => s.revenue > 0 || s.expensesTotal > 0
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-4 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-700 inline-block" />
            Chiffre d’affaires
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
            Marge brute
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-red-600 inline-block" />
            Dépenses
          </span>
        </div>

        <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
          <button
            type="button"
            onClick={() => setIncludeDepot(false)}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer ${
              !includeDepot
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Boutiques 1 vs 2
          </button>
          <button
            type="button"
            onClick={() => setIncludeDepot(true)}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer ${
              includeDepot
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Avec Dépôt
          </button>
        </div>
      </div>

      {!hasData ? (
        <div className="h-52 flex flex-col items-center justify-center text-center bg-slate-50/70 rounded-xl border border-dashed border-slate-200 px-4">
          <p className="text-sm font-semibold text-slate-700">
            Aucune opération enregistrée sur la période
          </p>
          <p className="text-xs text-slate-500 mt-1">
            L’histogramme comparatif s’alimente automatiquement depuis les ventes et dépenses Firebase.
          </p>
        </div>
      ) : (
        <div
          className={`grid gap-4 pt-2 ${
            displayedSites.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
          }`}
        >
          {displayedSites.map((site) => {
            const revPct = Math.max(2, Math.round((site.revenue / maxVal) * 100));
            const gmPct = Math.max(
              site.grossMargin > 0 ? 2 : 0,
              Math.round((Math.max(0, site.grossMargin) / maxVal) * 100)
            );
            const expPct = Math.max(
              site.expensesTotal > 0 ? 2 : 0,
              Math.round((site.expensesTotal / maxVal) * 100)
            );
            const isHovered = hoveredId === site.locationId;
            const shortName =
              site.locationId === 'depot_principal'
                ? 'Dépôt Principal'
                : site.locationId === 'boutique_1'
                ? 'Boutique 1'
                : site.locationId === 'boutique_2'
                ? 'Boutique 2'
                : site.locationName;

            return (
              <div
                key={site.locationId}
                onMouseEnter={() => setHoveredId(site.locationId)}
                onMouseLeave={() => setHoveredId(null)}
                className={`rounded-xl border p-3.5 transition-colors ${
                  isHovered
                    ? 'bg-slate-50 border-blue-200'
                    : 'bg-white border-slate-200'
                }`}
              >
                {/* Zone des barres verticales */}
                <div className="h-36 flex items-end justify-center gap-2.5 border-b border-slate-100 pb-2">
                  <div className="flex flex-col items-center justify-end h-full w-7">
                    <div
                      style={{ height: `${site.revenue > 0 ? revPct : 2}%` }}
                      className="w-full rounded-t-md bg-blue-700 transition-all duration-200"
                      title={`CA: ${formatFCFA(site.revenue)}`}
                    />
                  </div>
                  <div className="flex flex-col items-center justify-end h-full w-7">
                    <div
                      style={{ height: `${gmPct}%` }}
                      className="w-full rounded-t-md bg-emerald-600 transition-all duration-200"
                      title={`Marge: ${formatFCFA(site.grossMargin)}`}
                    />
                  </div>
                  <div className="flex flex-col items-center justify-end h-full w-7">
                    <div
                      style={{ height: `${expPct}%` }}
                      className="w-full rounded-t-md bg-red-600 transition-all duration-200"
                      title={`Dépenses: ${formatFCFA(site.expensesTotal)}`}
                    />
                  </div>
                </div>

                {/* Chiffres tabulaires détaillés */}
                <div className="mt-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-slate-900 truncate">
                      {shortName}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500">
                      {site.salesCount} vte(s)
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">CA</span>
                    <span className="font-mono font-bold tabular-nums text-blue-700">
                      {formatFCFA(site.revenue)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">Marge</span>
                    <span className="font-mono font-semibold tabular-nums text-emerald-700">
                      {formatFCFA(site.grossMargin)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">Dépenses</span>
                    <span className="font-mono font-semibold tabular-nums text-red-600">
                      {formatFCFA(site.expensesTotal)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
   3. RÉPARTITION DES DÉPENSES (Graphique Donut interactif)
   ============================================================================ */
const DONUT_COLORS: Record<ExpenseCategory, string> = {
  TRANSPORT: '#1d4ed8',
  FOURNITURES: '#059669',
  LOYER: '#7c3aed',
  ENTRETIEN: '#d97706',
  SALAIRES: '#dc2626',
  MARKETING: '#0284c7',
  DIVERS: '#475569',
};

interface ExpensesDonutChartProps {
  data: ExpenseCategoryBreakdownRow[];
  totalExpenses: number;
}

export const ExpensesDonutChart: React.FC<ExpensesDonutChartProps> = ({
  data,
  totalExpenses,
}) => {
  const [hoveredCat, setHoveredCat] = useState<ExpenseCategory | null>(null);

  const radius = 70;
  const circumference = 2 * Math.PI * radius;

  const segments = useMemo(() => {
    if (totalExpenses <= 0 || data.length === 0) return [];
    let accumulatedRatio = 0;
    return data.map((row) => {
      const ratio = row.totalAmount / totalExpenses;
      const strokeLength = ratio * circumference;
      const dashOffset = -accumulatedRatio * circumference;
      accumulatedRatio += ratio;
      return {
        ...row,
        strokeLength,
        dashOffset,
        color: DONUT_COLORS[row.category] || '#475569',
      };
    });
  }, [data, totalExpenses, circumference]);

  const activeSegment = segments.find((s) => s.category === hoveredCat) || null;

  if (totalExpenses <= 0 || segments.length === 0) {
    return (
      <div className="h-56 flex flex-col items-center justify-center text-center bg-slate-50/70 rounded-xl border border-dashed border-slate-200 px-4">
        <p className="text-sm font-semibold text-slate-700">
          Aucune dépense sur la période sélectionnée
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Les dépenses enregistrées apparaîtront ici ventilées par catégorie.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center">
      {/* Anneau SVG */}
      <div className="sm:col-span-5 flex items-center justify-center">
        <div className="relative w-44 h-44">
          <svg viewBox="0 0 180 180" className="w-full h-full -rotate-90">
            <circle
              cx="90"
              cy="90"
              r={radius}
              fill="none"
              stroke="#f1f5f9"
              strokeWidth="22"
            />
            {segments.map((seg) => {
              const isHighlighted =
                hoveredCat === null || hoveredCat === seg.category;
              return (
                <circle
                  key={seg.category}
                  cx="90"
                  cy="90"
                  r={radius}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={hoveredCat === seg.category ? 26 : 22}
                  strokeDasharray={`${seg.strokeLength} ${circumference}`}
                  strokeDashoffset={seg.dashOffset}
                  opacity={isHighlighted ? 1 : 0.35}
                  className="transition-all duration-150 cursor-pointer"
                  onMouseEnter={() => setHoveredCat(seg.category)}
                  onMouseLeave={() => setHoveredCat(null)}
                />
              );
            })}
          </svg>

          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-3 pointer-events-none">
            <span className="text-[10px] font-semibold text-slate-500 truncate max-w-[100px]">
              {activeSegment ? activeSegment.category : 'Total dépenses'}
            </span>
            <span className="text-sm font-black font-mono tabular-nums text-slate-900 mt-0.5">
              {formatCompactFCFA(
                activeSegment ? activeSegment.totalAmount : totalExpenses
              )}{' '}
              F
            </span>
            {activeSegment && (
              <span className="text-[11px] font-mono font-bold tabular-nums text-blue-700">
                {activeSegment.sharePercent.toFixed(1)}%
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Légende détaillée */}
      <div className="sm:col-span-7 divide-y divide-slate-100">
        {segments.map((seg) => (
          <div
            key={seg.category}
            onMouseEnter={() => setHoveredCat(seg.category)}
            onMouseLeave={() => setHoveredCat(null)}
            className={`py-2 px-2 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
              hoveredCat === seg.category ? 'bg-slate-50' : ''
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: seg.color }}
              />
              <span className="font-medium text-slate-800 truncate">
                {seg.label}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
              <span className="font-bold text-slate-900">
                {formatFCFA(seg.totalAmount)}
              </span>
              <span className="text-slate-500 w-11 text-right">
                {seg.sharePercent.toFixed(1)}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* ============================================================================
   4. TOP 10 DES ARTICLES VENDUS (Barres horizontales)
   ============================================================================ */
interface TopProductsChartProps {
  items: TopSoldProductRow[];
  showMargin?: boolean;
}

export const TopProductsChart: React.FC<TopProductsChartProps> = ({
  items,
  showMargin = false,
}) => {
  const maxUnits = useMemo(
    () => items.reduce((m, item) => Math.max(m, item.unitsSold), 0) || 1,
    [items]
  );

  if (items.length === 0) {
    return (
      <div className="h-56 flex flex-col items-center justify-center text-center bg-slate-50/70 rounded-xl border border-dashed border-slate-200 px-4">
        <p className="text-sm font-semibold text-slate-700">
          Aucun article vendu sur la période
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Le classement Top 10 des matériels informatiques s’affichera après les premières ventes.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {items.map((item, idx) => {
        const widthPct = Math.max(6, Math.round((item.unitsSold / maxUnits) * 100));
        return (
          <div key={item.productId} className="space-y-1">
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-5 text-[11px] font-mono font-bold tabular-nums text-slate-400 shrink-0">
                  #{idx + 1}
                </span>
                <span className="font-mono text-[11px] text-blue-700 font-semibold shrink-0">
                  {item.reference}
                </span>
                <span className="font-semibold text-slate-900 truncate">
                  {item.name}
                </span>
              </div>

              <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                <span className="font-bold text-slate-900">
                  {item.unitsSold} u.
                </span>
                <span className="text-slate-600 font-semibold min-w-[92px] text-right">
                  {formatFCFA(item.revenue)}
                </span>
                {showMargin && (
                  <span className="hidden md:inline text-emerald-700 font-semibold min-w-[82px] text-right">
                    +{formatCompactFCFA(item.grossMargin)} F
                  </span>
                )}
              </div>
            </div>

            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                style={{ width: `${widthPct}%` }}
                className={`h-full rounded-full transition-all duration-300 ${
                  idx === 0
                    ? 'bg-blue-700'
                    : idx <= 2
                    ? 'bg-blue-600'
                    : 'bg-sky-500'
                }`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
