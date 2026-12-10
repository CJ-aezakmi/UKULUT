import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNotification } from '../utils/notifications';
import * as api from '../api';
import { openExternal } from '../utils/external';
import PsbStaticTab, { type PsbStaticProduct } from './PsbStaticTab';

interface PSBProxyModalProps {
    isOpen: boolean;
    onClose: () => void;
    onProxiesImported: () => void;
}

/** PSB "sub-user": a login with its own traffic balance. Shown in the UI as «доступ». */
interface SubUser {
    id: number;
    data: {
        subuser_id?: number;
        username?: string;
        password?: string;
        traffic_available?: unknown;
        traffic_used?: unknown;
        hash?: string;
    };
    type: string;
    user: number;
}

interface Country { country_code: string; country_name: string }
interface NameValue { name: string; value: string }
interface Hostname { type?: string; name: string; value: string }

/** Product from GET /products (public catalog). */
interface PsbProduct {
    id: number;
    title: string;
    type: string;
    price: number;
    status: boolean;
    data?: { traffic?: number | string; price_per_gb?: string; ip_count?: number; category_name?: string; usage_based?: boolean };
}

type Category = 'mobile' | 'residential' | 'datacenter' | 'static';
type ResPool = 'pool-1' | 'pool-3' | 'pool-2';

const CATEGORIES: { key: Category; title: string; about: string }[] = [
    { key: 'mobile', title: 'Мобильные', about: 'IP мобильных операторов 4G/5G. Оплата за трафик.' },
    { key: 'residential', title: 'Резидентские', about: 'IP домашних интернет-провайдеров. Оплата за трафик.' },
    { key: 'datacenter', title: 'Датацентр', about: 'Быстрые IP серверов в датацентрах. Оплата за трафик.' },
    { key: 'static', title: 'Статические', about: '' },
];

/** Residential tariffs as PSB names them on its site (Premium = pool-1, Best price = pool-3). */
const RES_POOLS: { key: ResPool; title: string; ips: string; about: string }[] = [
    { key: 'pool-1', title: 'Premium', ips: '90M+ IP', about: 'Максимальный охват и гибкая ротация с выбором страны, штата, города и ASN' },
    { key: 'pool-3', title: 'Best price', ips: '30M+ IP', about: 'Выгодная цена, выбор страны, штата, города и ASN' },
    { key: 'pool-2', title: 'Старый тариф', ips: '', about: 'Продажи закрыты, работает только остаток трафика' },
];

const PSB_KEY_URL = 'http://psbproxy.io/?utm_source=partner&utm_medium=soft&utm_term=antic&utm_campaign=openincognito';
const PSB_ACCOUNT_URL = 'https://psbproxy.io/account';

let regionNamesRu: { of: (c: string) => string | undefined } | null = null;
try {
    regionNamesRu = new (Intl as any).DisplayNames(['ru'], { type: 'region' });
} catch {
    regionNamesRu = null;
}

function countryRu(c: Country): string {
    try {
        return regionNamesRu?.of(c.country_code.toUpperCase()) || c.country_name;
    } catch {
        return c.country_name;
    }
}

function gb(val: unknown): string {
    const n = typeof val === 'number' ? val : parseFloat(String(val ?? '0'));
    return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

function cleanError(err: unknown): string {
    return String(err).replace(/^Failed to [^:]+:\s*/i, '').replace(/^Error:\s*/i, '');
}

function typeFor(category: Category, pool: ResPool): string {
    if (category === 'mobile') return 'mobile-proxy-pool-1';
    if (category === 'datacenter') return 'datacenter-proxy-pool-1';
    return `residential-proxy-${pool}`;
}

function poolOf(type: string): string {
    const m = type.match(/pool-(\d+)/);
    return m ? `pool-${m[1]}` : 'pool-1';
}

// ────── shared styles (the modal's original dark look, no icons) ──────
const labelCls = 'block text-xs text-gray-500 mb-1.5';
const fieldCls = 'w-full px-3.5 py-2.5 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg text-sm text-white placeholder-gray-600 focus:outline-none focus:border-[#4a6cf7] transition-colors disabled:opacity-40';
const primaryBtn = 'py-2.5 bg-[#4a6cf7] hover:bg-[#3d5de0] text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const greenBtn = 'py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-40';
const linkBtn = 'text-xs text-gray-400 hover:text-white transition-colors disabled:opacity-40 disabled:hover:text-gray-400';
const sectionTitle = 'text-sm font-semibold text-white';
const segBtn = (active: boolean) =>
    `flex-1 px-3 py-2.5 rounded-lg border text-sm text-left transition-colors ${active ? 'border-[#4a6cf7] bg-[#4a6cf7]/10 text-white' : 'border-[#2a2a2a] bg-[#0f0f0f] text-gray-400 hover:text-gray-200'}`;

export default function PSBProxyModal({ isOpen, onClose, onProxiesImported }: PSBProxyModalProps) {
    const { showNotification } = useNotification();
    const [view, setView] = useState<'login' | 'main'>('login');
    const [apiKey, setApiKey] = useState('');
    const [loggingIn, setLoggingIn] = useState(false);

    const [category, setCategory] = useState<Category>('residential');
    const [resPool, setResPool] = useState<ResPool>('pool-1');
    const [products, setProducts] = useState<PsbProduct[]>([]);
    const [subUsers, setSubUsers] = useState<SubUser[]>([]);
    const [subUsersLoaded, setSubUsersLoaded] = useState(false);
    const [selectedId, setSelectedId] = useState<number | null>(null);

    // Buy traffic
    const [buyMode, setBuyMode] = useState<'new' | 'topup' | null>(null);
    const [buyGb, setBuyGb] = useState('5');
    const [buying, setBuying] = useState(false);

    // Proxy list generator
    const [countries, setCountries] = useState<Country[]>([]);
    const [formats, setFormats] = useState<NameValue[]>([]);
    const [hostnames, setHostnames] = useState<Hostname[]>([]);
    const [protocols, setProtocols] = useState<NameValue[]>([]);
    const [country, setCountry] = useState('');
    const [format, setFormat] = useState('hostname:port:login:password');
    const [hostname, setHostname] = useState('');
    const [protocol, setProtocol] = useState('http');
    const [rotation, setRotation] = useState<'rotating' | 'sticky'>('rotating');
    const [stickyMinutes, setStickyMinutes] = useState(30);
    const [proxyCount, setProxyCount] = useState(10);
    const [generating, setGenerating] = useState(false);
    const [generated, setGenerated] = useState<string[]>([]);
    const [importing, setImporting] = useState(false);

    // IP whitelist
    const [myIp, setMyIp] = useState('');
    const [whitelist, setWhitelist] = useState<unknown[]>([]);
    const [whitelistOpen, setWhitelistOpen] = useState(false);

    const currentType = typeFor(category, resPool);
    const accesses = useMemo(() => subUsers.filter(s => s.type === currentType), [subUsers, currentType]);
    const selected = accesses.find(s => s.id === selectedId) || null;
    const pool = poolOf(currentType);
    const isPool3 = pool === 'pool-3';
    const hasPool2 = subUsers.some(s => s.type === 'residential-proxy-pool-2');

    // Base (1 GB) product for a traffic type: buying it with `amount` gives that many GB.
    // Ids and prices change with PSB tariffs, so they always come from the live catalog.
    const baseProduct = useCallback((type: string): PsbProduct | null =>
        products
            .filter(p => p.status && p.type === type)
            .sort((a, b) => Number(a.data?.traffic ?? 0) - Number(b.data?.traffic ?? 0))[0] || null, [products]);

    const pricePerGb = useCallback((type: string): number | null => {
        const p = baseProduct(type);
        if (!p) return null;
        const perGb = parseFloat(String(p.data?.price_per_gb ?? ''));
        return Number.isFinite(perGb) && perGb > 0 ? perGb : p.price / Math.max(1, Number(p.data?.traffic ?? 1));
    }, [baseProduct]);

    /** Lowest per-GB price over all volume tiers — what PSB advertises as «от $… за ГБ». */
    const minPricePerGb = useCallback((type: string): number | null => {
        const prices = products
            .filter(p => p.status && p.type === type)
            .map(p => parseFloat(String(p.data?.price_per_gb ?? '')))
            .filter(n => Number.isFinite(n) && n > 0);
        return prices.length ? Math.min(...prices) : null;
    }, [products]);

    const staticProducts: PsbStaticProduct[] = products
        .filter(p => p.status && p.type === 'static-proxy-package')
        .map(p => ({ id: p.id, title: p.title, price: p.price, data: p.data }));

    // ────── loading ──────

    useEffect(() => {
        if (isOpen && view === 'login' && !apiKey) {
            const saved = localStorage.getItem('psb_api_key');
            if (saved) setApiKey(saved);
        }
    }, [isOpen, view]); // eslint-disable-line react-hooks/exhaustive-deps

    const loadSubUsers = useCallback(async () => {
        try {
            const result = await api.psbGetSubUsers(apiKey);
            setSubUsers(result?.data || []);
        } catch (err) {
            showNotification('Ошибка', `Не удалось загрузить доступы: ${cleanError(err)}`, 'error');
        } finally {
            setSubUsersLoaded(true);
        }
    }, [apiKey, showNotification]);

    useEffect(() => {
        if (view !== 'main') return;
        loadSubUsers();
        api.psbGetProducts().then(list => setProducts(Array.isArray(list) ? list : [])).catch(() => setProducts([]));
        api.psbGetMyIp().then(setMyIp).catch(() => undefined);
    }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

    // Keep a selected access for the current proxy type.
    useEffect(() => {
        if (!accesses.some(a => a.id === selectedId)) setSelectedId(accesses[0]?.id ?? null);
        setGenerated([]);
        setBuyMode(null);
    }, [accesses]); // eslint-disable-line react-hooks/exhaustive-deps

    // Generator options depend on the pool and product type.
    useEffect(() => {
        if (view !== 'main' || category === 'static') return;
        let alive = true;
        Promise.all([
            api.psbGetCountries(apiKey, pool, currentType),
            api.psbGetFormats(apiKey, pool),
            api.psbGetHostnames(apiKey, pool),
            api.psbGetProtocols(apiKey, pool),
        ]).then(([c, f, h, p]) => {
            if (!alive) return;
            setCountries(c || []);
            setFormats(f || []);
            setHostnames(h || []);
            setProtocols(p || []);
            setHostname(prev => (h || []).some((x: Hostname) => x.value === prev) ? prev : (h?.[0]?.value || ''));
            setCountry('');
        }).catch(err => console.error('[PSB] pool options', err));
        return () => { alive = false; };
    }, [view, category, pool, currentType, apiKey]);

    const loadWhitelist = useCallback(async () => {
        if (!selected) return;
        try {
            const data = await api.psbGetWhitelist(apiKey, pool, selected.id);
            setWhitelist(Array.isArray(data) ? data : []);
        } catch {
            setWhitelist([]);
        }
    }, [apiKey, pool, selected]);

    useEffect(() => {
        if (whitelistOpen) loadWhitelist();
    }, [whitelistOpen, loadWhitelist]);

    const sortedCountries = useMemo(
        () => [...countries].sort((a, b) => countryRu(a).localeCompare(countryRu(b), 'ru')),
        [countries],
    );

    // ────── actions ──────

    const handleLogin = async () => {
        if (!apiKey.trim()) return;
        setLoggingIn(true);
        try {
            const [ok, message] = await api.psbValidateKey(apiKey.trim());
            if (!ok) {
                showNotification('Ошибка', message || 'Неверный API ключ', 'error');
                return;
            }
            localStorage.setItem('psb_api_key', apiKey.trim());
            setView('main');
        } catch (err) {
            showNotification('Ошибка', `Не удалось подключиться: ${cleanError(err)}`, 'error');
        } finally {
            setLoggingIn(false);
        }
    };

    const handleLogout = () => {
        localStorage.removeItem('psb_api_key');
        setView('login');
        setApiKey('');
        setSubUsers([]);
        setSubUsersLoaded(false);
        setSelectedId(null);
        setGenerated([]);
    };

    const handleBuy = async () => {
        const amount = parseInt(buyGb, 10);
        const product = baseProduct(currentType);
        const perGb = pricePerGb(currentType);
        if (!amount || amount < 1 || !product || perGb === null || !buyMode) return;
        const price = (amount * perGb).toFixed(2);
        setBuying(true);
        try {
            await api.psbBuyProduct(apiKey, product.id, 'balance', amount);
            if (buyMode === 'topup' && selected) {
                await api.psbGiveTraffic(apiKey, selected.id, amount);
                showNotification('Готово', `Доступ ${selected.data.username || '#' + selected.id} пополнен на ${amount} ГБ (~$${price})`, 'success');
            } else {
                const fundAtCreate = currentType === 'residential-proxy-pool-3';
                const created = await api.psbCreateSubUser(apiKey, currentType, fundAtCreate ? amount : undefined);
                if (!fundAtCreate) {
                    try {
                        await api.psbGiveTraffic(apiKey, created.id, amount);
                    } catch (err) {
                        showNotification('Внимание', `Доступ создан, но ${amount} ГБ остались на основном балансе PSB: ${cleanError(err)}`, 'warning', 9000);
                    }
                }
                setSelectedId(created.id);
                showNotification('Готово', `Создан доступ с ${amount} ГБ трафика (~$${price})`, 'success');
            }
            setBuyMode(null);
            await loadSubUsers();
        } catch (err) {
            showNotification('Покупка не удалась', cleanError(err), 'error', 9000);
        } finally {
            setBuying(false);
        }
    };

    const handleDelete = async () => {
        if (!selected) return;
        if (!window.confirm('Удалить этот доступ? Оставшийся трафик вернётся на основной баланс PSB.')) return;
        try {
            await api.psbDeleteSubUser(apiKey, selected.id);
            showNotification('Готово', 'Доступ удалён', 'success');
            setSelectedId(null);
            await loadSubUsers();
        } catch (err) {
            showNotification('Ошибка', cleanError(err), 'error');
        }
    };

    const handleGenerate = async () => {
        if (!selected) return;
        setGenerating(true);
        try {
            const params: Record<string, unknown> = {
                subUser_id: selected.id,
                format,
                hostname,
                protocol,
                rotation: isPool3 ? rotation : 'rotating',
                proxy_count: proxyCount,
            };
            if (country) params.location = country;
            if (isPool3) {
                if (rotation === 'sticky') params.lifetime = Math.max(3, Math.min(1440, stickyMinutes));
            } else {
                params.type = selected.type;
            }
            setGenerated(await api.psbGenerateProxyList(apiKey, pool, params));
        } catch (err) {
            showNotification('Не удалось получить прокси', cleanError(err), 'error');
        } finally {
            setGenerating(false);
        }
    };

    const handleImport = async () => {
        setImporting(true);
        let ok = 0;
        for (const line of generated) {
            try {
                await api.psbImportProxy(line, protocol, country || undefined);
                ok++;
            } catch (e) {
                console.error('[PSB] import failed', e);
            }
        }
        setImporting(false);
        showNotification('Добавлено в Antic', `${ok} из ${generated.length} прокси`, ok ? 'success' : 'error');
        if (ok) onProxiesImported();
    };

    const copyGenerated = () => {
        navigator.clipboard.writeText(generated.join('\n')).then(
            () => showNotification('Скопировано', `${generated.length} прокси`, 'success', 2500),
            () => undefined,
        );
    };

    const addMyIp = async () => {
        if (!selected || !myIp) return;
        try {
            await api.psbAddWhitelistIp(apiKey, pool, myIp, selected.id);
            await loadWhitelist();
        } catch (err) {
            showNotification('Ошибка', cleanError(err), 'error');
        }
    };

    const removeIp = async (ip: string) => {
        if (!selected) return;
        try {
            await api.psbRemoveWhitelistIp(apiKey, pool, ip, selected.id);
            await loadWhitelist();
        } catch (err) {
            showNotification('Ошибка', cleanError(err), 'error');
        }
    };

    if (!isOpen) return null;

    const info = CATEGORIES.find(c => c.key === category)!;
    const perGb = pricePerGb(currentType);
    const amount = parseInt(buyGb, 10);
    const canSell = perGb !== null;

    // ────── render ──────

    const renderBuyForm = () => (
        <div className="border border-[#2a2a2a] bg-[#141414] rounded-lg p-4 space-y-3">
            <p className="text-sm text-white">
                {buyMode === 'topup' && selected
                    ? `Пополнить доступ ${selected.data.username || '#' + selected.id}`
                    : 'Новый доступ с трафиком'}
            </p>
            <div>
                <label className={labelCls}>Сколько ГБ</label>
                <div className="flex gap-2">
                    <input type="number" min={1} step={1} value={buyGb} onChange={e => setBuyGb(e.target.value)} className={fieldCls} />
                    {[1, 5, 10, 25, 50].map(v => (
                        <button
                            key={v}
                            onClick={() => setBuyGb(String(v))}
                            className={`px-3 rounded-lg border text-xs transition-colors ${buyGb === String(v) ? 'border-[#4a6cf7] text-white' : 'border-[#2a2a2a] text-gray-500 hover:text-gray-300'}`}
                        >
                            {v}
                        </button>
                    ))}
                </div>
            </div>
            <p className="text-xs text-gray-500">
                {perGb !== null ? `$${perGb.toFixed(2)} за ГБ` : 'Цена загружается…'}
                {perGb !== null && amount >= 1 && <> · итого <span className="text-white">~${(amount * perGb).toFixed(2)}</span></>}
                {' · '}списывается с баланса PSB
            </p>
            <div className="flex items-center gap-4">
                <button onClick={handleBuy} disabled={buying || !(amount >= 1) || perGb === null} className={`flex-1 ${primaryBtn}`}>
                    {buying ? 'Покупка...' : amount >= 1 && perGb !== null ? `Купить ${amount} ГБ за ~$${(amount * perGb).toFixed(2)}` : 'Укажите количество ГБ'}
                </button>
                <button onClick={() => setBuyMode(null)} disabled={buying} className={linkBtn}>Отмена</button>
            </div>
        </div>
    );

    const renderTraffic = () => (
        <div className="space-y-6">
            <p className="text-sm text-gray-400">
                {info.about}
                {category !== 'residential' && perGb !== null && <> Цена: <span className="text-white">${perGb.toFixed(2)} за ГБ</span>.</>}
            </p>

            {category === 'residential' && (
                <div>
                    <label className={labelCls}>Тариф</label>
                    <div className="flex gap-2">
                        {RES_POOLS.filter(p => p.key !== 'pool-2' || hasPool2).map(p => {
                            const from = minPricePerGb(`residential-proxy-${p.key}`);
                            return (
                                <button key={p.key} onClick={() => setResPool(p.key)} className={`${segBtn(resPool === p.key)} flex flex-col justify-start`}>
                                    <div className="flex items-baseline justify-between gap-2">
                                        <span className="font-medium text-[15px]">{p.title}</span>
                                        {from !== null && <span className="text-xs text-gray-400 shrink-0">от ${from.toFixed(2)} за ГБ</span>}
                                    </div>
                                    {p.ips && <div className="text-xs text-[#6b8aff] mt-0.5">{p.ips}</div>}
                                    <div className="text-xs text-gray-500 mt-1 leading-snug">{p.about}</div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* ===== ACCESSES ===== */}
            <section className="space-y-3">
                <div className="flex items-center justify-between">
                    <h3 className={sectionTitle}>Ваши доступы</h3>
                    {canSell && buyMode === null && (
                        <button onClick={() => { setBuyMode('new'); setBuyGb('5'); }} className="text-xs text-[#6b8aff] hover:text-white transition-colors">
                            + Купить трафик
                        </button>
                    )}
                </div>
                <p className="text-xs text-gray-500 -mt-1.5">
                    Доступ — это логин с собственным балансом трафика. Из него получаются прокси.
                </p>

                {!subUsersLoaded && <p className="text-sm text-gray-500">Загрузка...</p>}

                {subUsersLoaded && accesses.length === 0 && buyMode === null && (
                    <div className="border border-dashed border-[#2a2a2a] rounded-lg px-4 py-5 text-center">
                        <p className="text-sm text-gray-400">Доступов этого типа пока нет</p>
                        {canSell
                            ? <button onClick={() => { setBuyMode('new'); setBuyGb('5'); }} className={`mt-3 px-5 ${primaryBtn}`}>Купить трафик</button>
                            : <p className="text-xs text-gray-600 mt-1">PSB сейчас не продаёт этот трафик</p>}
                    </div>
                )}

                {accesses.length > 0 && (
                    <div className="space-y-2">
                        {accesses.map(a => {
                            const active = a.id === selectedId;
                            return (
                                <button
                                    key={a.id}
                                    onClick={() => setSelectedId(a.id)}
                                    className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${active ? 'border-[#4a6cf7] bg-[#4a6cf7]/5' : 'border-[#222] bg-[#111] hover:border-[#333]'}`}
                                >
                                    <div className="flex items-center justify-between gap-3">
                                        <span className="text-sm text-white font-medium truncate">{a.data.username || `Доступ #${a.id}`}</span>
                                        <span className="text-sm text-emerald-400 shrink-0">{gb(a.data.traffic_available)} ГБ</span>
                                    </div>
                                    <div className="text-xs text-gray-500 mt-0.5">израсходовано {gb(a.data.traffic_used)} ГБ</div>
                                </button>
                            );
                        })}
                    </div>
                )}

                {selected && buyMode === null && (
                    <div className="flex items-center gap-4">
                        {canSell && <button onClick={() => { setBuyMode('topup'); setBuyGb('5'); }} className={linkBtn}>Пополнить выбранный</button>}
                        <button onClick={handleDelete} className="text-xs text-gray-500 hover:text-red-400 transition-colors">Удалить выбранный</button>
                    </div>
                )}

                {buyMode !== null && renderBuyForm()}

                {pool === 'pool-2' && (
                    <p className="text-xs text-amber-300/80">PSB больше не продаёт этот тариф: остаток трафика работает, для новых покупок выберите Premium или Best price.</p>
                )}
            </section>

            {/* ===== GET PROXIES ===== */}
            {selected && (
                <section className="space-y-3 border-t border-[#222] pt-5">
                    <h3 className={sectionTitle}>Получить прокси</h3>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className={labelCls}>Страна</label>
                            <select value={country} onChange={e => setCountry(e.target.value)} className={fieldCls}>
                                <option value="">Любая страна</option>
                                {sortedCountries.map(c => <option key={c.country_code} value={c.country_code}>{countryRu(c)}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>Протокол</label>
                            <select value={protocol} onChange={e => setProtocol(e.target.value)} className={fieldCls}>
                                {(protocols.length ? protocols : [{ name: 'HTTP', value: 'http' }, { name: 'SOCKS5', value: 'socks5' }]).map(p => (
                                    <option key={p.value} value={p.value}>{p.name}</option>
                                ))}
                            </select>
                        </div>
                        {isPool3 && (
                            <div>
                                <label className={labelCls}>Смена IP</label>
                                <select value={rotation} onChange={e => setRotation(e.target.value as 'rotating' | 'sticky')} className={fieldCls}>
                                    <option value="rotating">Новый IP на каждый запрос</option>
                                    <option value="sticky">Один IP на время сессии</option>
                                </select>
                            </div>
                        )}
                        {isPool3 && rotation === 'sticky' && (
                            <div>
                                <label className={labelCls}>Длительность сессии, минут</label>
                                <input
                                    type="number" min={3} max={1440} value={stickyMinutes}
                                    onChange={e => setStickyMinutes(Math.max(3, Math.min(1440, parseInt(e.target.value) || 30)))}
                                    className={fieldCls}
                                />
                            </div>
                        )}
                        <div>
                            <label className={labelCls}>Сервер</label>
                            <select value={hostname} onChange={e => setHostname(e.target.value)} className={fieldCls}>
                                {hostnames.length === 0 && <option value="">По умолчанию</option>}
                                {hostnames.map(h => <option key={h.value} value={h.value}>{h.value}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className={labelCls}>Сколько прокси</label>
                            <input
                                type="number" min={1} max={1000} value={proxyCount}
                                onChange={e => setProxyCount(Math.max(1, Math.min(1000, parseInt(e.target.value) || 1)))}
                                className={fieldCls}
                            />
                        </div>
                        <div className="col-span-2">
                            <label className={labelCls}>Формат строки</label>
                            <select value={format} onChange={e => setFormat(e.target.value)} className={fieldCls}>
                                {(formats.length ? formats : [{ name: 'hostname:port:login:password', value: 'hostname:port:login:password' }]).map(f => (
                                    <option key={f.value} value={f.value}>{f.name}</option>
                                ))}
                            </select>
                        </div>
                    </div>
                    <button onClick={handleGenerate} disabled={generating} className={`w-full ${primaryBtn}`}>
                        {generating ? 'Получение...' : `Получить ${proxyCount} прокси`}
                    </button>

                    {generated.length > 0 && (
                        <div className="border border-[#252525] rounded-lg overflow-hidden">
                            <div className="flex items-center justify-between px-4 py-2.5 bg-[#141414] border-b border-[#222]">
                                <span className="text-xs text-gray-400">Готово: {generated.length}</span>
                                <button onClick={copyGenerated} className={linkBtn}>Копировать</button>
                            </div>
                            <div className="max-h-40 overflow-y-auto p-3 font-mono text-[11px] leading-[1.7] text-gray-500 select-all bg-[#111]">
                                {generated.map((p, i) => <div key={i}>{p}</div>)}
                            </div>
                            <div className="p-3 bg-[#141414] border-t border-[#222]">
                                <button onClick={handleImport} disabled={importing} className={`w-full ${greenBtn}`}>
                                    {importing ? 'Добавление...' : `Добавить ${generated.length} прокси в Antic`}
                                </button>
                            </div>
                        </div>
                    )}

                    <details className="group" onToggle={e => setWhitelistOpen((e.target as HTMLDetailsElement).open)}>
                        <summary className="text-xs text-gray-500 hover:text-gray-300 cursor-pointer select-none">
                            Подключение без пароля по IP (белый список)
                        </summary>
                        <div className="mt-3 space-y-2">
                            <div className="flex items-center gap-3">
                                <span className="text-sm text-gray-400">Ваш IP: <span className="font-mono text-white">{myIp || '—'}</span></span>
                                <button onClick={addMyIp} disabled={!myIp} className="text-xs text-[#6b8aff] hover:text-white transition-colors disabled:opacity-40">Добавить в белый список</button>
                            </div>
                            {whitelist.length === 0 ? (
                                <p className="text-xs text-gray-600">Белый список пуст</p>
                            ) : whitelist.map((entry, i) => {
                                const ip = typeof entry === 'string' ? entry : (entry as { ip?: string }).ip || JSON.stringify(entry);
                                return (
                                    <div key={i} className="flex items-center justify-between px-3 py-2 bg-[#111] border border-[#222] rounded-lg">
                                        <span className="text-sm font-mono text-gray-300">{ip}</span>
                                        <button onClick={() => removeIp(ip)} className="text-xs text-gray-500 hover:text-red-400 transition-colors">Удалить</button>
                                    </div>
                                );
                            })}
                        </div>
                    </details>
                </section>
            )}
        </div>
    );

    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={onClose}>
            <div
                className="bg-[#161616] border border-[#252525] rounded-xl shadow-2xl shadow-black/50 w-full max-w-[760px] max-h-[88vh] flex flex-col overflow-hidden"
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-[#222] bg-[#1a1a1a]">
                    <div>
                        <h2 className="text-[15px] font-semibold text-white leading-tight">PSB Proxy</h2>
                        <p className="text-xs text-gray-500 mt-0.5">{view === 'login' ? 'Подключение к сервису' : 'Мобильные, резидентские, датацентр и статические прокси'}</p>
                    </div>
                    <div className="flex items-center gap-4">
                        {view === 'main' && (
                            <>
                                <button onClick={() => openExternal(PSB_ACCOUNT_URL)} className={linkBtn}>Пополнить баланс</button>
                                <button onClick={handleLogout} className="text-xs text-gray-400 hover:text-red-400 transition-colors">Выйти</button>
                            </>
                        )}
                        <button onClick={onClose} className="text-gray-500 hover:text-white text-xl leading-none px-1" aria-label="Закрыть">×</button>
                    </div>
                </div>

                <div className="overflow-y-auto flex-1">
                    {view === 'login' && (
                        <div className="px-6 py-10">
                            <div className="max-w-sm mx-auto space-y-4">
                                <div className="text-center">
                                    <h3 className="text-lg font-semibold text-white">Введите API ключ PSB</h3>
                                    <p className="text-sm text-gray-500 mt-1">Ключ находится в личном кабинете PSB, раздел «Партнёрство»</p>
                                </div>
                                <input
                                    type="password"
                                    value={apiKey}
                                    onChange={e => setApiKey(e.target.value)}
                                    onKeyDown={e => e.key === 'Enter' && handleLogin()}
                                    placeholder="Вставьте ключ..."
                                    className={fieldCls}
                                />
                                <button onClick={handleLogin} disabled={loggingIn || !apiKey.trim()} className={`w-full ${primaryBtn}`}>
                                    {loggingIn ? 'Проверка...' : 'Подключить'}
                                </button>
                                <p className="text-xs text-gray-600 text-center">
                                    Нет аккаунта?{' '}
                                    <button onClick={() => openExternal(PSB_KEY_URL)} className="text-[#6b8aff] hover:text-white transition-colors">Зарегистрироваться в PSB</button>
                                </p>
                            </div>
                        </div>
                    )}

                    {view === 'main' && (
                        <div>
                            <div className="px-6 pt-4">
                                <div className="flex gap-1 bg-[#111] p-1 rounded-lg">
                                    {CATEGORIES.map(c => (
                                        <button
                                            key={c.key}
                                            onClick={() => setCategory(c.key)}
                                            className={`flex-1 py-2 rounded-md text-[13px] font-medium transition-colors ${category === c.key ? 'bg-[#1e1e1e] text-white' : 'text-gray-500 hover:text-gray-300'}`}
                                        >
                                            {c.title}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="px-6 py-5">
                                {category === 'static'
                                    ? <PsbStaticTab apiKey={apiKey} products={staticProducts} notify={showNotification} onProxiesImported={onProxiesImported} />
                                    : renderTraffic()}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
