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

function cleanError(err: unknown): string {
    return String(err).replace(/^Error:\s*/i, '');
}

const STATUS: Record<string, { label: string; cls: string }> = {
    active: { label: 'Активна', cls: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' },
    expired: { label: 'Истекла', cls: 'bg-gray-500/10 text-gray-400 border-gray-500/20' },
    cancelled: { label: 'Отменена', cls: 'bg-red-500/10 text-red-400 border-red-500/20' },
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
const chip = (active: boolean) =>
    `px-3 py-2 rounded-lg text-xs font-medium border transition-all flex items-center gap-2 ${
        active ? 'bg-[#4a6cf7]/15 border-[#4a6cf7]/40 text-white' : 'bg-[#0f0f0f] border-[#222] text-gray-400 hover:border-[#333] hover:text-gray-200'
    }`;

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

    return (
        <div className="space-y-6">
            {/* ===== MY SUBSCRIPTIONS ===== */}
            <section className="space-y-3">
                <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">Мои статические прокси</h3>
                    <button
                        onClick={loadSubs}
                        disabled={subsLoading}
                        className="px-2.5 py-1.5 bg-white/5 hover:bg-white/10 text-gray-400 hover:text-gray-200 rounded-lg text-[11px] transition-all border border-white/5 flex items-center gap-1.5 disabled:opacity-40"
                    >
                        {subsLoading ? <Spinner className="w-3 h-3" /> : (
                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                        )}
                        Обновить
                    </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <label className={labelCls}>Протокол при импорте</label>
                        <select value={protocol} onChange={e => setProtocol(e.target.value as 'http' | 'socks5')} className={selectCls}>
                            <option value="http">HTTP / HTTPS</option>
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

                {subsLoading && subs === null && (
                    <div className="py-8 flex justify-center text-[#4a6cf7]"><Spinner className="w-5 h-5" /></div>
                )}
                {subsError && (
                    <div className="border border-red-500/20 bg-red-500/5 rounded-lg px-4 py-3 text-xs text-red-300">{subsError}</div>
                )}
                {subs !== null && !subsError && subs.length === 0 && (
                    <div className="py-8 text-center">
                        <p className="text-sm text-gray-500">Пока нет статических прокси</p>
                        <p className="text-xs text-gray-600 mt-1">Купите пакет ниже — IP закрепляются за вами на месяц</p>
                    </div>
                )}

                {subs && subs.length > 0 && (
                    <div className="space-y-2">
                        {subs.map(sub => {
                            const { ips } = credentials(sub);
                            const st = STATUS[sub.status] || { label: sub.status, cls: 'bg-gray-500/10 text-gray-400 border-gray-500/20' };
                            const left = daysLeft(sub.expires_at);
                            const busy = busyId === sub.id;
                            return (
                                <div key={sub.id} className="bg-[#111] border border-[#222] rounded-lg px-4 py-3 hover:border-[#2a2a2a] transition-colors">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <Flag code={toCountryCode(sub.country)} className="w-5 h-[15px]" />
                                                <span className="text-sm text-white font-medium truncate">{sub.title}</span>
                                                <span className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${st.cls}`}>{st.label}</span>
                                                {sub.category_name && <span className="text-[10px] text-gray-500">{sub.category_name}</span>}
                                            </div>
                                            <div className="flex items-center gap-3 mt-1 text-xs text-gray-500 flex-wrap">
                                                <span>{countryLabel(sub.country)}</span>
                                                <span><span className="text-gray-300">{ips.length || sub.ip_count || 0}</span> IP</span>
                                                <span>
                                                    до {formatDate(sub.expires_at)}
                                                    {left !== null && left >= 0 && <span className={left <= 3 ? 'text-amber-400' : 'text-gray-600'}> · {left} дн.</span>}
                                                </span>
                                                {sub.purpose_name && <span className="text-gray-600">{sub.purpose_name}</span>}
                                            </div>
                                        </div>
                                        <label className="flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer shrink-0 mt-0.5" title="Автопродление">
                                            <input type="checkbox" checked={sub.auto_renewal} disabled={busy} onChange={() => runAction(sub, 'auto')} className="accent-[#4a6cf7]" />
                                            Автопродление
                                        </label>
                                    </div>
                                    {ips.length > 0 && (
                                        <div className="mt-2 font-mono text-[11px] text-gray-500 leading-[1.7] max-h-20 overflow-y-auto">
                                            {ips.slice(0, 6).map(ip => <div key={ip}>{String(ip).split(':')[0]}:{port}</div>)}
                                            {ips.length > 6 && <div className="text-gray-600">…и ещё {ips.length - 6}</div>}
                                        </div>
                                    )}
                                    <div className="flex gap-2 mt-3">
                                        <button
                                            onClick={() => importSub(sub)}
                                            disabled={busy || sub.status !== 'active'}
                                            className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-all disabled:opacity-40 flex items-center justify-center gap-1.5"
                                        >
                                            {busy ? <Spinner className="w-3.5 h-3.5" /> : (
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                                            )}
                                            Импортировать {ips.length || ''}
                                        </button>
                                        <button
                                            onClick={() => runAction(sub, 'swap')}
                                            disabled={busy || sub.status !== 'active'}
                                            className="px-3 py-2 bg-white/5 hover:bg-white/10 border border-white/5 text-gray-300 rounded-lg text-xs font-medium transition-all disabled:opacity-40"
                                        >
                                            Сменить IP
                                        </button>
                                        <button
                                            onClick={() => runAction(sub, 'renew')}
                                            disabled={busy}
                                            className="px-3 py-2 bg-white/5 hover:bg-white/10 border border-white/5 text-gray-300 rounded-lg text-xs font-medium transition-all disabled:opacity-40"
                                        >
                                            Продлить
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {/* ===== BUY ===== */}
            <section className="space-y-3 border-t border-[#222] pt-5">
                <h3 className="text-sm font-semibold text-white">Купить статические прокси</h3>

                <div className="grid grid-cols-2 gap-2">
                    {products.map(p => {
                        const isIsp = (p.data?.category_name || p.title).toLowerCase().includes('residential') || (p.data?.category_name || '').toLowerCase().includes('isp');
                        const active = product?.id === p.id;
                        return (
                            <button
                                key={p.id}
                                onClick={() => selectProduct(p)}
                                className={`text-left rounded-xl border px-4 py-3 transition-all ${
                                    active ? 'border-[#4a6cf7]/50 bg-[#4a6cf7]/10' : 'border-[#222] bg-[#111] hover:border-[#333]'
                                }`}
                            >
                                <div className="flex items-center justify-between">
                                    <span className="text-sm font-semibold text-white">{isIsp ? 'Static ISP' : 'Static Datacenter'}</span>
                                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${isIsp ? 'bg-amber-500/15 text-amber-300' : 'bg-violet-500/15 text-violet-300'}`}>NEW</span>
                                </div>
                                <p className="text-[11px] text-gray-500 mt-0.5">{p.data?.category_name || p.title}</p>
                                <p className="text-sm mt-2">
                                    <span className="text-emerald-400 font-semibold">${p.price}</span>
                                    <span className="text-gray-500 text-xs"> / {p.data?.ip_count || 1} IP · месяц</span>
                                </p>
                            </button>
                        );
                    })}
                    {products.length === 0 && (
                        <p className="col-span-2 text-xs text-gray-600 py-4 text-center">PSB сейчас не продаёт статические пакеты</p>
                    )}
                </div>

                {product && detailsLoading && (
                    <div className="py-6 flex justify-center text-[#4a6cf7]"><Spinner className="w-5 h-5" /></div>
                )}

                {product && details && (
                    <div className="space-y-4 bg-[#141414] border border-[#252525] rounded-lg p-4">
                        <div>
                            <label className={labelCls}>Назначение</label>
                            <div className="flex flex-wrap gap-2">
                                {purposes.map(p => (
                                    <button key={p.id} onClick={() => { setPurposeId(p.id); setCountry(''); setConfirming(false); }} className={chip(purposeId === p.id)}>
                                        {p.display_name}
                                    </button>
                                ))}
                                {purposes.length === 0 && <span className="text-xs text-gray-600">Нет доступных вариантов</span>}
                            </div>
                        </div>

                        {purpose && (
                            <div>
                                <label className={labelCls}>Страна</label>
                                <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
                                    {countries.map(c => (
                                        <button key={c} onClick={() => { setCountry(c); setConfirming(false); }} className={chip(country === c)}>
                                            <Flag code={toCountryCode(c)} className="w-4 h-3" />
                                            {countryLabel(c)}
                                        </button>
                                    ))}
                                    {countries.length === 0 && <span className="text-xs text-gray-600">Для этого назначения нет стран</span>}
                                </div>
                            </div>
                        )}

                        {isOther && (
                            <div>
                                <label className={labelCls}>Для чего нужны прокси</label>
                                <input value={usageDescription} onChange={e => setUsageDescription(e.target.value)} maxLength={500} placeholder="Кратко опишите задачу" className={inputCls} />
                            </div>
                        )}

                        {purpose && country && (
                            <div className="grid grid-cols-2 gap-3 items-end">
                                <div>
                                    <label className={labelCls}>Количество пакетов</label>
                                    <input
                                        type="number" min={1} max={1000} value={count}
                                        onChange={e => { setCount(Math.max(1, Math.min(1000, parseInt(e.target.value) || 1))); setConfirming(false); }}
                                        className={inputCls}
                                    />
                                </div>
                                <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer pb-3">
                                    <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} className="accent-[#4a6cf7]" />
                                    Автопродление каждый месяц
                                </label>
                            </div>
                        )}

                        <div className="flex items-center justify-between pt-1">
                            <p className="text-xs text-gray-500">
                                {count * (product.data?.ip_count || 1)} IP · {countryLabel(country) !== '—' ? countryLabel(country) : 'страна не выбрана'}
                            </p>
                            <p className="text-sm text-gray-400">Итого: <span className="text-emerald-400 font-semibold">${total.toFixed(2)}</span></p>
                        </div>

                        {!confirming ? (
                            <button
                                onClick={() => setConfirming(true)}
                                disabled={!canBuy}
                                className="w-full py-2.5 bg-[#4a6cf7] hover:bg-[#3d5de0] text-white rounded-lg text-sm font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                                {canBuy ? `Купить за $${total.toFixed(2)}` : 'Выберите назначение и страну'}
                            </button>
                        ) : (
                            <div className="flex gap-2">
                                <button
                                    onClick={handleBuy}
                                    disabled={buying}
                                    className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium transition-all disabled:opacity-40 flex items-center justify-center gap-2"
                                >
                                    {buying && <Spinner />}
                                    Подтвердить: ${total.toFixed(2)} с баланса PSB
                                </button>
                                <button onClick={() => setConfirming(false)} disabled={buying} className="px-4 py-2.5 bg-white/5 hover:bg-white/10 text-gray-300 rounded-lg text-sm transition-all">
                                    Отмена
                                </button>
                            </div>
                        )}
                    </div>
                )}

                {product?.data?.usage_based && (
                    <p className="text-xs text-gray-500">Этот пакет оплачивается по факту использования — оформите его в личном кабинете PSB.</p>
                )}
            </section>
        </div>
    );
}
