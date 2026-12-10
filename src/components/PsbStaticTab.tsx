import { useState, useEffect, useMemo, useCallback } from 'react';
import * as api from '../api';
import Flag from './Flag';
import type { PsbStaticPackageDetails, PsbStaticSubscription, PsbStaticCredentials } from '../types';

/** A `static-proxy-package` product from GET /products. */
export interface PsbStaticProduct {
    id: number;
    title: string;
    price: number;
    data?: { ip_count?: number; category_name?: string; usage_based?: boolean };
}

interface Props {
    apiKey: string;
    products: PsbStaticProduct[];
    notify: (title: string, message: string, type: 'success' | 'error' | 'warning' | 'info', duration?: number) => void;
    onProxiesImported: () => void;
}

/** Ports PSB serves static proxies on (same list as the PSB account page); HTTP and SOCKS5 on each. */
const STATIC_PORTS = ['5432', '2534', '3389', '5433'];

// ────── helpers ──────

let regionNamesRu: { of: (c: string) => string | undefined } | null = null;
const nameToCode = new Map<string, string>();
try {
    regionNamesRu = new (Intl as any).DisplayNames(['ru'], { type: 'region' });
    const en = new (Intl as any).DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++) {
        for (let b = 65; b <= 90; b++) {
            const code = String.fromCharCode(a, b);
            const name = en.of(code);
            if (name && name !== code) nameToCode.set(name.toLowerCase(), code);
        }
    }
    // PSB / common aliases
    for (const [alias, code] of [['usa', 'US'], ['uk', 'GB'], ['great britain', 'GB'], ['russia', 'RU'], ['south korea', 'KR'], ['vietnam', 'VN'], ['czech republic', 'CZ'], ['turkey', 'TR']] as const) {
        nameToCode.set(alias, code);
    }
} catch {
    /* Intl.DisplayNames unavailable — flags fall back to the globe icon */
}

/** "Germany" / "DE" / "de" → "DE" */
function toCountryCode(value?: string | null): string | null {
    if (!value) return null;
    const v = value.trim();
    if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
    return nameToCode.get(v.toLowerCase()) || null;
}

function countryLabel(value?: string | null): string {
    if (!value) return '—';
    const code = toCountryCode(value);
    try {
        return (code && regionNamesRu?.of(code)) || value;
    } catch {
        return value;
    }
}

function credentials(sub: PsbStaticSubscription): Required<PsbStaticCredentials> {
    const raw = sub.ip_addresses;
    if (Array.isArray(raw)) return { ips: raw, login: '', password: '' };
    return { ips: raw?.ips || [], login: raw?.login || '', password: raw?.password || '' };
}

function formatDate(s?: string | null): string {
    if (!s) return '—';
    const d = new Date(s);
    return isNaN(d.getTime()) ? s : d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function daysLeft(s?: string | null): number | null {
    if (!s) return null;
    const diff = new Date(s).getTime() - Date.now();
    return isNaN(diff) ? null : Math.ceil(diff / 86_400_000);
}

function productName(p: PsbStaticProduct): string {
    const cat = (p.data?.category_name || p.title).toLowerCase();
    return cat.includes('isp') || cat.includes('residential') ? 'Static ISP' : 'Static Datacenter';
}

function cleanError(err: unknown): string {
    return String(err).replace(/^Error:\s*/i, '');
}

const STATUS: Record<string, { label: string; cls: string }> = {
    active: { label: 'активна', cls: 'text-emerald-400' },
    expired: { label: 'истекла', cls: 'text-gray-500' },
    cancelled: { label: 'отменена', cls: 'text-red-400' },
};

const Spinner = ({ className = 'w-4 h-4' }: { className?: string }) => (
    <svg className={`${className} animate-spin`} viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
);

const labelCls = 'block text-[11px] font-semibold text-gray-500 mb-1.5 uppercase tracking-wider';
const selectCls = 'w-full px-3.5 py-2.5 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg text-sm text-white focus:outline-none focus:border-[#4a6cf7] focus:ring-1 focus:ring-[#4a6cf7]/20 transition-all';
const inputCls = 'w-full px-3.5 py-2.5 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg text-sm text-white placeholder-gray-600 focus:outline-none focus:border-[#4a6cf7] focus:ring-1 focus:ring-[#4a6cf7]/20 transition-all';
export default function PsbStaticTab({ apiKey, products, notify, onProxiesImported }: Props) {
    // My subscriptions
    const [subs, setSubs] = useState<PsbStaticSubscription[] | null>(null);
    const [subsLoading, setSubsLoading] = useState(false);
    const [subsError, setSubsError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<number | null>(null);
    const [protocol, setProtocol] = useState<'http' | 'socks5'>('http');
    const [port, setPort] = useState(STATIC_PORTS[0]);

    // Purchase
    const [product, setProduct] = useState<PsbStaticProduct | null>(null);
    const [details, setDetails] = useState<PsbStaticPackageDetails | null>(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [purposeId, setPurposeId] = useState<number | null>(null);
    const [country, setCountry] = useState('');
    const [count, setCount] = useState(1);
    const [autoRenew, setAutoRenew] = useState(false);
    const [usageDescription, setUsageDescription] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [buying, setBuying] = useState(false);

    const loadSubs = useCallback(async () => {
        setSubsLoading(true);
        setSubsError(null);
        try {
            setSubs(await api.psbStaticSubscriptions(apiKey));
        } catch (err) {
            setSubsError(cleanError(err));
        } finally {
            setSubsLoading(false);
        }
    }, [apiKey]);

    useEffect(() => {
        loadSubs();
    }, [loadSubs]);

    const selectProduct = async (p: PsbStaticProduct) => {
        setProduct(p);
        setDetails(null);
        setPurposeId(null);
        setCountry('');
        setCount(1);
        setConfirming(false);
        setUsageDescription('');
        if (p.data?.usage_based) return;
        setDetailsLoading(true);
        try {
            setDetails(await api.psbStaticPackageDetails(apiKey, p.id));
        } catch (err) {
            notify('Ошибка', `Не удалось загрузить пакет: ${cleanError(err)}`, 'error');
        } finally {
            setDetailsLoading(false);
        }
    };

    const purposes = details?.purposes || [];
    const purpose = purposes.find(p => p.id === purposeId) || null;
    const countries = useMemo(() => Object.keys(purpose?.countries || {}), [purpose]);
    const isOther = purpose?.display_name?.trim().toLowerCase() === 'other';
    const total = product ? product.price * count : 0;
    const canBuy = !!product && !!purpose && !!country && count >= 1 && (!isOther || usageDescription.trim().length > 0);

    const handleBuy = async () => {
        if (!product || !purpose || !country) return;
        setBuying(true);
        try {
            const res = await api.psbStaticBuy(apiKey, product.id, purpose.id, country, count, autoRenew, isOther ? usageDescription : undefined);
            if (res?.payment_link) {
                notify('Оплата', 'PSB вернул ссылку на внешнюю оплату — пополните баланс и повторите покупку.', 'warning', 8000);
            } else {
                notify('Покупка оформлена', res?.message || `Статические прокси: ${count} шт. Подписка появится в списке через несколько секунд.`, 'success', 7000);
            }
            setConfirming(false);
            setProduct(null);
            setDetails(null);
            setTimeout(loadSubs, 3000);
        } catch (err) {
            notify('Покупка не удалась', cleanError(err), 'error', 9000);
        } finally {
            setBuying(false);
        }
    };

    const importSub = async (sub: PsbStaticSubscription) => {
        const { ips, login, password } = credentials(sub);
        if (ips.length === 0) {
            notify('Нет IP', 'PSB ещё не выдал адреса для этой подписки. Обновите список через минуту.', 'warning');
            return;
        }
        setBusyId(sub.id);
        let ok = 0;
        const cc = toCountryCode(sub.country) || undefined;
        for (const ip of ips) {
            const host = String(ip).split(':')[0];
            const line = login && password ? `${host}:${port}:${login}:${password}` : `${host}:${port}`;
            try {
                await api.psbImportProxy(line, protocol, cc);
                ok++;
            } catch (e) {
                console.error('[PSB static] import failed', host, e);
            }
        }
        setBusyId(null);
        notify('Импорт', `Добавлено ${ok} из ${ips.length} (${protocol.toUpperCase()}, порт ${port})`, ok ? 'success' : 'error');
        if (ok) onProxiesImported();
    };

    const runAction = async (sub: PsbStaticSubscription, action: 'swap' | 'renew' | 'auto') => {
        if (action === 'swap' && !window.confirm(`Заменить все IP подписки «${sub.title}» на новые? Старые адреса перестанут работать.`)) return;
        if (action === 'renew' && !window.confirm(`Продлить «${sub.title}» на месяц? Оплата с баланса PSB.`)) return;
        setBusyId(sub.id);
        try {
            const updated =
                action === 'swap' ? await api.psbStaticSwap(apiKey, sub.id)
                    : action === 'renew' ? await api.psbStaticRenew(apiKey, sub.id)
                        : await api.psbStaticSetAutoRenewal(apiKey, sub.id, !sub.auto_renewal);
            if (updated && typeof updated === 'object' && 'id' in updated) {
                setSubs(prev => (prev || []).map(s => (s.id === sub.id ? { ...s, ...updated } : s)));
            } else {
                await loadSubs();
            }
            notify('Готово', action === 'swap' ? 'IP-адреса заменены. Импортируйте подписку заново.' : action === 'renew' ? 'Подписка продлена на месяц' : `Автопродление ${sub.auto_renewal ? 'выключено' : 'включено'}`, 'success');
        } catch (err) {
            notify('Ошибка', cleanError(err), 'error', 8000);
        } finally {
            setBusyId(null);
        }
    };

    const accentBtn = 'w-full py-2.5 bg-[#4a6cf7] hover:bg-[#3d5de0] active:bg-[#3452cc] text-white rounded-lg text-sm font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed';
    const linkBtn = 'text-xs text-gray-500 hover:text-white transition-colors disabled:opacity-40 disabled:hover:text-gray-500';

    return (
        <div className="space-y-6">
            {/* ===== MY SUBSCRIPTIONS ===== */}
            <div className="space-y-3">
                <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                        Мои подписки{subs && subs.length > 0 ? ` (${subs.length})` : ''}
                    </span>
                    <button onClick={loadSubs} disabled={subsLoading} className={linkBtn}>
                        {subsLoading ? 'Загрузка...' : 'Обновить'}
                    </button>
                </div>

                {subsError && <p className="text-xs text-red-400">{subsError}</p>}

                {subs !== null && !subsError && subs.length === 0 && (
                    <div className="py-8 text-center">
                        <p className="text-sm text-gray-500">Нет статических прокси</p>
                        <p className="text-xs text-gray-600 mt-1">Купите пакет ниже — IP закрепляются за вами на месяц</p>
                    </div>
                )}

                {subs && subs.length > 0 && (
                    <>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelCls}>Протокол</label>
                                <select value={protocol} onChange={e => setProtocol(e.target.value as 'http' | 'socks5')} className={selectCls}>
                                    <option value="http">HTTP</option>
                                    <option value="socks5">SOCKS5</option>
                                </select>
                            </div>
                            <div>
                                <label className={labelCls}>Порт</label>
                                <select value={port} onChange={e => setPort(e.target.value)} className={selectCls}>
                                    {STATIC_PORTS.map(p => <option key={p} value={p}>{p}</option>)}
                                </select>
                            </div>
                        </div>

                        <div className="space-y-2">
                            {subs.map(sub => {
                                const { ips } = credentials(sub);
                                const st = STATUS[sub.status] || { label: sub.status, cls: 'text-gray-500' };
                                const left = daysLeft(sub.expires_at);
                                const busy = busyId === sub.id;
                                const active = sub.status === 'active';
                                return (
                                    <div key={sub.id} className="px-4 py-3 rounded-lg border bg-[#111] border-[#222]">
                                        <div className="flex items-center justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <Flag code={toCountryCode(sub.country)} className="w-4 h-3" />
                                                    <span className="text-sm text-white font-medium truncate">{sub.title}</span>
                                                </div>
                                                <div className="text-xs text-gray-500 mt-0.5">
                                                    {ips.length || sub.ip_count || 0} IP · до {formatDate(sub.expires_at)}
                                                    {left !== null && left >= 0 && left <= 3 && <span className="text-amber-400"> ({left} дн.)</span>}
                                                    {' · '}<span className={st.cls}>{st.label}</span>
                                                </div>
                                            </div>
                                            <button
                                                onClick={() => importSub(sub)}
                                                disabled={busy || !active}
                                                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-all disabled:opacity-40 shrink-0 flex items-center gap-1.5"
                                            >
                                                {busy && <Spinner className="w-3 h-3" />}
                                                Импорт
                                            </button>
                                        </div>
                                        <div className="flex items-center gap-4 mt-2.5 pt-2.5 border-t border-[#1e1e1e]">
                                            <button onClick={() => runAction(sub, 'swap')} disabled={busy || !active} className={linkBtn}>Сменить IP</button>
                                            <button onClick={() => runAction(sub, 'renew')} disabled={busy} className={linkBtn}>Продлить на месяц</button>
                                            <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer ml-auto">
                                                <input type="checkbox" checked={sub.auto_renewal} disabled={busy} onChange={() => runAction(sub, 'auto')} className="accent-[#4a6cf7]" />
                                                Автопродление
                                            </label>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </div>

            {/* ===== BUY ===== */}
            <div className="space-y-3 border-t border-[#222] pt-5">
                <span className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Купить</span>

                {products.length === 0 ? (
                    <p className="text-xs text-gray-600">PSB сейчас не продаёт статические пакеты</p>
                ) : (
                    <>
                        <div>
                            <label className={labelCls}>Тип</label>
                            <select
                                value={product?.id ?? ''}
                                onChange={e => {
                                    const p = products.find(x => x.id === Number(e.target.value));
                                    if (p) selectProduct(p);
                                }}
                                className={selectCls}
                            >
                                <option value="" disabled>Выберите тип</option>
                                {products.map(p => (
                                    <option key={p.id} value={p.id}>
                                        {productName(p)} — ${p.price} за {p.data?.ip_count || 1} IP в месяц
                                    </option>
                                ))}
                            </select>
                        </div>

                        {detailsLoading && <p className="text-xs text-gray-500">Загрузка...</p>}

                        {product?.data?.usage_based && (
                            <p className="text-xs text-gray-500">Этот пакет оплачивается по факту использования — оформите его в личном кабинете PSB.</p>
                        )}

                        {product && details && (
                            <>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className={labelCls}>Назначение</label>
                                        <select
                                            value={purposeId ?? ''}
                                            onChange={e => { setPurposeId(Number(e.target.value)); setCountry(''); setConfirming(false); }}
                                            className={selectCls}
                                        >
                                            <option value="" disabled>Выберите</option>
                                            {purposes.map(p => <option key={p.id} value={p.id}>{p.display_name}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className={labelCls}>Страна</label>
                                        <select
                                            value={country}
                                            onChange={e => { setCountry(e.target.value); setConfirming(false); }}
                                            disabled={!purpose}
                                            className={`${selectCls} disabled:opacity-40`}
                                        >
                                            <option value="" disabled>{purpose ? 'Выберите' : 'Сначала назначение'}</option>
                                            {countries.map(c => <option key={c} value={c}>{countryLabel(c)}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className={labelCls}>Количество</label>
                                        <input
                                            type="number" min={1} max={1000} value={count}
                                            onChange={e => { setCount(Math.max(1, Math.min(1000, parseInt(e.target.value) || 1))); setConfirming(false); }}
                                            className={inputCls}
                                        />
                                    </div>
                                    <label className="flex items-center gap-2 text-sm text-gray-400 cursor-pointer self-end pb-2.5">
                                        <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} className="accent-[#4a6cf7]" />
                                        Автопродление
                                    </label>
                                </div>

                                {isOther && (
                                    <div>
                                        <label className={labelCls}>Для чего нужны прокси</label>
                                        <input value={usageDescription} onChange={e => setUsageDescription(e.target.value)} maxLength={500} className={inputCls} />
                                    </div>
                                )}

                                {!confirming ? (
                                    <button onClick={() => setConfirming(true)} disabled={!canBuy} className={accentBtn}>
                                        {canBuy ? `Купить ${count * (product.data?.ip_count || 1)} IP за $${total.toFixed(2)}` : 'Выберите назначение и страну'}
                                    </button>
                                ) : (
                                    <div className="space-y-2">
                                        <button onClick={handleBuy} disabled={buying} className={accentBtn}>
                                            {buying ? 'Покупка...' : `Подтвердить оплату $${total.toFixed(2)} с баланса PSB`}
                                        </button>
                                        <button onClick={() => setConfirming(false)} disabled={buying} className={`w-full ${linkBtn}`}>Отмена</button>
                                    </div>
                                )}
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
