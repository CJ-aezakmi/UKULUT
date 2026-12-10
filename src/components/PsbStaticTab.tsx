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
    for (const [alias, code] of [['usa', 'US'], ['uk', 'GB'], ['great britain', 'GB'], ['russia', 'RU'], ['south korea', 'KR'], ['vietnam', 'VN'], ['czech republic', 'CZ'], ['turkey', 'TR']] as const) {
        nameToCode.set(alias, code);
    }
} catch {
    /* Intl.DisplayNames unavailable — country names are shown as PSB sends them */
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

/** PSB sends usage purposes in English; show them in Russian. Brand names stay as they are. */
const PURPOSE_RU: [RegExp, string][] = [
    [/^other$/i, 'Другое'],
    [/^general|universal|any purpose/i, 'Общее назначение'],
    [/social/i, 'Социальные сети'],
    [/e-?commerce|marketplace|online shop|shopping/i, 'Интернет-магазины и маркетплейсы'],
    [/sneaker/i, 'Кроссовки (sneaker-боты)'],
    [/ticket/i, 'Покупка билетов'],
    [/gam(e|ing)/i, 'Игры'],
    [/stream/i, 'Стриминг'],
    [/seo/i, 'SEO'],
    [/scrap|pars|crawl|data collect/i, 'Парсинг и сбор данных'],
    [/ad(s|vertis)|traffic arbitrage|marketing/i, 'Реклама и маркетинг'],
    [/bet|gambl|casino/i, 'Ставки'],
    [/crypto|airdrop/i, 'Криптовалюта'],
    [/e-?mail|mail/i, 'Почта'],
    [/travel|booking/i, 'Путешествия и бронирование'],
    [/account (creation|registration)|multi-?account/i, 'Регистрация и мультиаккаунтинг'],
];

function purposeLabel(name?: string | null): string {
    const n = (name || '').trim();
    if (!n) return '—';
    for (const [re, ru] of PURPOSE_RU) if (re.test(n)) return ru;
    return n;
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

export type StaticKind = 'isp' | 'datacenter';

export function staticKind(p: PsbStaticProduct): StaticKind {
    const cat = `${p.data?.category_name || ''} ${p.title}`.toLowerCase();
    return cat.includes('isp') || cat.includes('residential') ? 'isp' : 'datacenter';
}

const KIND_LABEL: Record<StaticKind, string> = {
    isp: 'Резидентские (ISP)',
    datacenter: 'Датацентр',
};

const STATUS: Record<string, { label: string; cls: string }> = {
    active: { label: 'активна', cls: 'text-emerald-400' },
    expired: { label: 'истекла', cls: 'text-gray-500' },
    cancelled: { label: 'отменена', cls: 'text-red-400' },
};

const labelCls = 'block text-xs text-gray-500 mb-1.5';
const fieldCls = 'w-full px-3.5 py-2.5 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg text-sm text-white placeholder-gray-600 focus:outline-none focus:border-[#4a6cf7] transition-colors disabled:opacity-40';
const primaryBtn = 'w-full py-2.5 bg-[#4a6cf7] hover:bg-[#3d5de0] text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const linkBtn = 'text-xs text-gray-400 hover:text-white transition-colors disabled:opacity-40 disabled:hover:text-gray-400';
const segBtn = (active: boolean) =>
    `flex-1 px-3 py-2.5 rounded-lg border text-sm text-left transition-colors ${active ? 'border-[#4a6cf7] bg-[#4a6cf7]/10 text-white' : 'border-[#2a2a2a] bg-[#0f0f0f] text-gray-400 hover:text-gray-200'}`;

export default function PsbStaticTab({ apiKey, products, notify, onProxiesImported }: Props) {
    const [subs, setSubs] = useState<PsbStaticSubscription[] | null>(null);
    const [subsLoading, setSubsLoading] = useState(false);
    const [subsError, setSubsError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<number | null>(null);
    const [protocol, setProtocol] = useState<'http' | 'socks5'>('http');
    const [port, setPort] = useState(STATIC_PORTS[0]);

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
            notify('Ошибка', `Не удалось загрузить тариф: ${cleanError(err)}`, 'error');
        } finally {
            setDetailsLoading(false);
        }
    };

    const purposes = useMemo(
        () => [...(details?.purposes || [])].sort((a, b) => purposeLabel(a.display_name).localeCompare(purposeLabel(b.display_name), 'ru')),
        [details],
    );
    const purpose = purposes.find(p => p.id === purposeId) || null;
    const countries = useMemo(
        () => Object.keys(purpose?.countries || {}).sort((a, b) => countryLabel(a).localeCompare(countryLabel(b), 'ru')),
        [purpose],
    );
    const isOther = purpose?.display_name?.trim().toLowerCase() === 'other';
    const ipsTotal = count * (product?.data?.ip_count || 1);
    const total = product ? product.price * count : 0;
    const canBuy = !!product && !!purpose && !!country && count >= 1 && (!isOther || usageDescription.trim().length > 0);

    const handleBuy = async () => {
        if (!product || !purpose || !country) return;
        setBuying(true);
        try {
            const res = await api.psbStaticBuy(apiKey, product.id, purpose.id, country, count, autoRenew, isOther ? usageDescription : undefined);
            if (res?.payment_link) {
                notify('Недостаточно средств', 'Пополните баланс PSB и повторите покупку.', 'warning', 8000);
            } else {
                notify('Покупка оформлена', `${ipsTotal} IP, ${countryLabel(country)}. Прокси появятся в списке через несколько секунд.`, 'success', 7000);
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
            notify('Адреса ещё не выданы', 'PSB ещё не выдал IP для этой покупки. Обновите список через минуту.', 'warning');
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
        notify('Добавлено в Antic', `${ok} из ${ips.length} прокси (${protocol.toUpperCase()}, порт ${port})`, ok ? 'success' : 'error');
        if (ok) onProxiesImported();
    };

    const runAction = async (sub: PsbStaticSubscription, action: 'swap' | 'renew' | 'auto') => {
        if (action === 'swap' && !window.confirm(`Заменить все IP в «${sub.title}» на новые? Старые адреса перестанут работать.`)) return;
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
            notify('Готово', action === 'swap' ? 'IP заменены. Добавьте прокси в Antic заново.' : action === 'renew' ? 'Продлено на месяц' : `Автопродление ${sub.auto_renewal ? 'выключено' : 'включено'}`, 'success');
        } catch (err) {
            notify('Ошибка', cleanError(err), 'error', 8000);
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="space-y-6">
            <p className="text-sm text-gray-400">
                Статические прокси — постоянные IP, закреплённые за вами на месяц. Оплата за количество IP, трафик не ограничен.
            </p>

            {/* ===== MY STATIC PROXIES ===== */}
            <section className="space-y-3">
                <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">Мои статические прокси</h3>
                    <button onClick={loadSubs} disabled={subsLoading} className={linkBtn}>
                        {subsLoading ? 'Загрузка...' : 'Обновить'}
                    </button>
                </div>

                {subsError && <p className="text-xs text-red-400">{subsError}</p>}

                {subs !== null && !subsError && subs.length === 0 && (
                    <p className="text-sm text-gray-500 py-2">Пока нет. Купите их ниже.</p>
                )}

                {subs && subs.length > 0 && (
                    <>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelCls}>Протокол при добавлении в Antic</label>
                                <select value={protocol} onChange={e => setProtocol(e.target.value as 'http' | 'socks5')} className={fieldCls}>
                                    <option value="http">HTTP</option>
                                    <option value="socks5">SOCKS5</option>
                                </select>
                            </div>
                            <div>
                                <label className={labelCls}>Порт</label>
                                <select value={port} onChange={e => setPort(e.target.value)} className={fieldCls}>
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
                                const kind = /isp|residential/i.test(sub.category_name || sub.title) ? KIND_LABEL.isp : KIND_LABEL.datacenter;
                                return (
                                    <div key={sub.id} className="px-4 py-3 rounded-lg border bg-[#111] border-[#222]">
                                        <div className="flex items-center justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-2 text-sm text-white">
                                                    <Flag code={toCountryCode(sub.country)} className="w-4 h-3" />
                                                    <span className="font-medium">{countryLabel(sub.country)}</span>
                                                    <span className="text-gray-500">· {kind}</span>
                                                </div>
                                                <div className="text-xs text-gray-500 mt-0.5">
                                                    {ips.length || sub.ip_count || 0} IP · {purposeLabel(sub.purpose_name)} · до {formatDate(sub.expires_at)}
                                                    {left !== null && left >= 0 && left <= 3 && <span className="text-amber-400"> (осталось {left} дн.)</span>}
                                                    {' · '}<span className={st.cls}>{st.label}</span>
                                                </div>
                                            </div>
                                            <button
                                                onClick={() => importSub(sub)}
                                                disabled={busy || !active}
                                                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-40 shrink-0"
                                            >
                                                {busy ? 'Подождите...' : 'Добавить в Antic'}
                                            </button>
                                        </div>
                                        <div className="flex items-center gap-4 mt-2.5 pt-2.5 border-t border-[#1e1e1e]">
                                            <button onClick={() => runAction(sub, 'swap')} disabled={busy || !active} className={linkBtn}>Заменить IP</button>
                                            <button onClick={() => runAction(sub, 'renew')} disabled={busy} className={linkBtn}>Продлить на месяц</button>
                                            <label className="flex items-center gap-1.5 text-xs text-gray-400 cursor-pointer ml-auto">
                                                <input type="checkbox" checked={sub.auto_renewal} disabled={busy} onChange={() => runAction(sub, 'auto')} className="accent-[#4a6cf7]" />
                                                Продлевать автоматически
                                            </label>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </section>

            {/* ===== BUY ===== */}
            <section className="space-y-4 border-t border-[#222] pt-5">
                <h3 className="text-sm font-semibold text-white">Купить статические прокси</h3>

                {products.length === 0 ? (
                    <p className="text-sm text-gray-500">PSB сейчас не продаёт статические прокси.</p>
                ) : (
                    <>
                        <div>
                            <label className={labelCls}>Тип</label>
                            <div className="flex gap-2">
                                {products.map(p => (
                                    <button key={p.id} onClick={() => selectProduct(p)} className={segBtn(product?.id === p.id)}>
                                        <div className="font-medium">{KIND_LABEL[staticKind(p)]}</div>
                                        <div className="text-xs text-gray-500 mt-0.5">${p.price} за IP в месяц</div>
                                    </button>
                                ))}
                            </div>
                        </div>

                        {detailsLoading && <p className="text-sm text-gray-500">Загрузка...</p>}

                        {product?.data?.usage_based && (
                            <p className="text-sm text-gray-500">Этот тариф оплачивается по факту использования — оформите его в личном кабинете PSB.</p>
                        )}

                        {product && details && (
                            <>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className={labelCls}>Для чего нужны прокси</label>
                                        <select
                                            value={purposeId ?? ''}
                                            onChange={e => { setPurposeId(Number(e.target.value)); setCountry(''); setConfirming(false); }}
                                            className={fieldCls}
                                        >
                                            <option value="" disabled>Выберите</option>
                                            {purposes.map(p => <option key={p.id} value={p.id}>{purposeLabel(p.display_name)}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className={labelCls}>Страна</label>
                                        <select
                                            value={country}
                                            onChange={e => { setCountry(e.target.value); setConfirming(false); }}
                                            disabled={!purpose}
                                            className={fieldCls}
                                        >
                                            <option value="" disabled>{purpose ? 'Выберите' : 'Сначала выберите назначение'}</option>
                                            {countries.map(c => <option key={c} value={c}>{countryLabel(c)}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className={labelCls}>Количество IP</label>
                                        <input
                                            type="number" min={1} max={1000} value={count}
                                            onChange={e => { setCount(Math.max(1, Math.min(1000, parseInt(e.target.value) || 1))); setConfirming(false); }}
                                            className={fieldCls}
                                        />
                                    </div>
                                    <label className="flex items-center gap-2 text-sm text-gray-400 cursor-pointer self-end pb-2.5">
                                        <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} className="accent-[#4a6cf7]" />
                                        Продлевать автоматически
                                    </label>
                                </div>

                                {isOther && (
                                    <div>
                                        <label className={labelCls}>Опишите задачу</label>
                                        <input value={usageDescription} onChange={e => setUsageDescription(e.target.value)} maxLength={500} className={fieldCls} />
                                    </div>
                                )}

                                {!confirming ? (
                                    <button onClick={() => setConfirming(true)} disabled={!canBuy} className={primaryBtn}>
                                        {canBuy ? `Купить ${ipsTotal} IP за $${total.toFixed(2)} в месяц` : 'Выберите назначение и страну'}
                                    </button>
                                ) : (
                                    <div className="space-y-2">
                                        <button onClick={handleBuy} disabled={buying} className={primaryBtn}>
                                            {buying ? 'Покупка...' : `Подтвердить: списать $${total.toFixed(2)} с баланса PSB`}
                                        </button>
                                        <button onClick={() => setConfirming(false)} disabled={buying} className={`w-full ${linkBtn}`}>Отмена</button>
                                    </div>
                                )}
                            </>
                        )}
                    </>
                )}
            </section>
        </div>
    );
}
