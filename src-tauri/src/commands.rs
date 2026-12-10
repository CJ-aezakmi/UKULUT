use crate::models::*;
use crate::browser;
use crate::proxy_api::ProxyApiClient;
use crate::proxy_checker::ProxyChecker;
use crate::storage::Storage;
use std::sync::Arc;
use tauri::State;
use std::sync::Mutex;
use std::process::Child;

// Глобальное хранилище для дочерних процессов
pub struct ProcessManager {
    processes: Mutex<Vec<Child>>,
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(Vec::new()),
        }
    }
    
    pub fn add_process(&self, child: Child) {
        if let Ok(mut processes) = self.processes.lock() {
            processes.push(child);
        }
    }
}

// ============================================================================
// PROFILE COMMANDS
// ============================================================================

#[tauri::command]
pub async fn get_profiles(storage: State<'_, Arc<Storage>>) -> Result<Vec<Profile>, String> {
    Ok(storage.get_profiles())
}

#[tauri::command]
pub async fn save_profile(
    profile: Profile,
    storage: State<'_, Arc<Storage>>,
) -> Result<(), String> {
    storage
        .save_profile(profile)
        .map_err(|e| format!("Failed to save profile: {}", e))
}

#[tauri::command]
pub async fn delete_profile(
    profile_name: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<(), String> {
    storage
        .delete_profile(&profile_name)
        .map_err(|e| format!("Failed to delete profile: {}", e))
}

#[tauri::command]
pub async fn launch_profile(
    profile_name: String,
    storage: State<'_, Arc<Storage>>,
    process_manager: State<'_, Arc<ProcessManager>>,
) -> Result<String, String> {
    let profile = storage
        .get_profile(&profile_name)
        .ok_or_else(|| "Profile not found".to_string())?;

    // Timezone/language "auto" follow the proxy exit IP. Look it up through the proxy;
    // fall back to the country saved with the proxy (from its last check).
    let proxy = profile.proxy.clone().filter(|p| !p.trim().is_empty());
    let (geo, proxy_country) = match &proxy {
        Some(p) => {
            let saved_country = storage
                .get_proxies()
                .into_iter()
                .find(|x| &x.proxy_str == p)
                .and_then(|x| x.country)
                .filter(|c| c.len() == 2);
            (browser::lookup_proxy_geo(p).await, saved_country)
        }
        None => (None, None),
    };
    let locale = browser::resolve_locale(&profile, proxy_country.as_deref(), geo);

    let child = browser::launch_chrome(&profile, &locale)?;
    process_manager.add_process(child);

    let mut details = Vec::new();
    if let Some(tz) = &locale.timezone {
        details.push(tz.clone());
    }
    if let Some(lang) = &locale.lang {
        details.push(lang.clone());
    }
    Ok(if details.is_empty() {
        format!("Профиль «{}» запущен", profile_name)
    } else {
        format!("Профиль «{}» запущен ({})", profile_name, details.join(", "))
    })
}

// ============================================================================
// PROXY COMMANDS
// ============================================================================

#[tauri::command]
pub async fn get_proxies(storage: State<'_, Arc<Storage>>) -> Result<Vec<Proxy>, String> {
    Ok(storage.get_proxies())
}

#[tauri::command]
pub async fn add_proxy(proxy_str: String, storage: State<'_, Arc<Storage>>) -> Result<(), String> {
    // Парсим прокси
    let parts: Vec<&str> = proxy_str.split("://").collect();
    if parts.len() != 2 {
        return Err("Invalid proxy format".to_string());
    }

    let protocol = parts[0].to_string();
    let rest = parts[1];

    let (host, port, username, password) = if rest.contains('@') {
        let auth_parts: Vec<&str> = rest.split('@').collect();
        let credentials: Vec<&str> = auth_parts[0].split(':').collect();
        let host_port: Vec<&str> = auth_parts[1].split(':').collect();

        (
            host_port[0].to_string(),
            host_port[1].parse::<u16>().map_err(|_| "Invalid port")?,
            Some(credentials[0].to_string()),
            Some(credentials[1].to_string()),
        )
    } else {
        let host_port: Vec<&str> = rest.split(':').collect();
        (
            host_port[0].to_string(),
            host_port[1].parse::<u16>().map_err(|_| "Invalid port")?,
            None,
            None,
        )
    };

    let proxy = Proxy {
        proxy_str,
        protocol,
        host,
        port,
        username,
        password,
        country: None,
        city: None,
        checked: false,
        last_check: None,
        latency: None,
    };

    storage
        .save_proxy(proxy)
        .map_err(|e| format!("Failed to save proxy: {}", e))
}

#[tauri::command]
pub async fn remove_proxy(
    proxy_str: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<(), String> {
    storage
        .remove_proxy(&proxy_str)
        .map_err(|e| format!("Failed to remove proxy: {}", e))
}

#[tauri::command]
pub async fn check_proxy(
    proxy_str: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<ProxyCheckResult, String> {
    let checker = ProxyChecker::new();
    let result = checker.check_proxy(&proxy_str).await;

    // Сохраняем результат проверки
    if result.status == "working" {
        let _ = storage.update_proxy(&proxy_str, &result);
        let _ = storage.save_proxy_check(&proxy_str, result.clone());
    }

    Ok(result)
}

#[tauri::command]
pub async fn import_proxies_from_text(
    proxies_text: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<Vec<String>, String> {
    let mut imported = Vec::new();

    for line in proxies_text.lines() {
        let line = line.trim();
        if !line.is_empty() && (line.starts_with("http://") || line.starts_with("socks5://")) {
            match add_proxy(line.to_string(), storage.clone()).await {
                Ok(_) => imported.push(line.to_string()),
                Err(_) => continue,
            }
        }
    }

    Ok(imported)
}

// ============================================================================
// API KEYS COMMANDS
// ============================================================================

#[tauri::command]
pub async fn save_api_key(
    service: String,
    key: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<(), String> {
    storage
        .save_api_key(&service, &key)
        .map_err(|e| format!("Failed to save API key: {}", e))
}

#[tauri::command]
pub async fn get_api_key(
    service: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<Option<String>, String> {
    Ok(storage.get_api_key(&service))
}

// ============================================================================
// SX.ORG API COMMANDS
// ============================================================================

#[tauri::command]
pub async fn sx_org_validate_key(api_key: String) -> Result<(bool, String), String> {
    let client = ProxyApiClient::new();
    client
        .sx_org_validate_key(&api_key)
        .await
        .map_err(|e| format!("Validation failed: {}", e))
}

#[tauri::command]
pub async fn sx_org_get_countries(api_key: String) -> Result<Vec<SXOrgCountry>, String> {
    let client = ProxyApiClient::new();
    client
        .sx_org_get_countries(&api_key)
        .await
        .map_err(|e| format!("Failed to get countries: {}", e))
}

#[tauri::command]
pub async fn sx_org_get_states(api_key: String, country_id: u32) -> Result<Vec<SXOrgState>, String> {
    let client = ProxyApiClient::new();
    client
        .sx_org_get_states(&api_key, country_id)
        .await
        .map_err(|e| format!("Failed to get states: {}", e))
}

#[tauri::command]
pub async fn sx_org_get_cities(
    api_key: String,
    state_id: u32,
    country_id: u32,
) -> Result<Vec<SXOrgCity>, String> {
    let client = ProxyApiClient::new();
    client
        .sx_org_get_cities(&api_key, state_id, country_id)
        .await
        .map_err(|e| format!("Failed to get cities: {}", e))
}

#[tauri::command]
pub async fn sx_org_create_proxy(
    api_key: String,
    country_code: String,
    state_name: Option<String>,
    city_name: Option<String>,
    connection_type: String,
    proxy_types: Vec<String>,
    proxy_name: String,
    storage: State<'_, Arc<Storage>>,
) -> Result<Vec<String>, String> {
    let client = ProxyApiClient::new();
    
    let proxy_types_refs: Vec<&str> = proxy_types.iter().map(|s| s.as_str()).collect();
    
    let proxies = client
        .sx_org_create_proxy(
            &api_key,
            &country_code,
            state_name.as_deref(),
            city_name.as_deref(),
            &connection_type,
            proxy_types_refs,
            &proxy_name,
        )
        .await
        .map_err(|e| format!("Failed to create proxy: {}", e))?;

    // Сохраняем созданные прокси
    for proxy_str in &proxies {
        let _ = add_proxy(proxy_str.clone(), storage.clone()).await;
    }

    Ok(proxies)
}

// ============================================================================
// PSB PROXY API COMMANDS
// ============================================================================

#[tauri::command]
pub async fn psb_validate_key(api_key: String) -> Result<(bool, String), String> {
    let client = ProxyApiClient::new();
    client
        .psb_validate_key(&api_key)
        .await
        .map_err(|e| format!("Validation failed: {}", e))
}

#[tauri::command]
pub async fn psb_get_sub_users(api_key: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_sub_users(&api_key)
        .await
        .map_err(|e| format!("Failed to get sub-users: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_create_sub_user(api_key: String, sub_type: String, available_traffic: Option<f64>) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_create_sub_user(&api_key, &sub_type, available_traffic)
        .await
        .map_err(|e| format!("Failed to create sub-user: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_get_products() -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    client
        .psb_get_products()
        .await
        .map_err(|e| format!("Failed to get products: {}", e))
}

#[tauri::command]
pub async fn psb_buy_product(api_key: String, product_id: u32, payment_type: String, amount: Option<u32>) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    client
        .psb_buy_product(&api_key, product_id, &payment_type, amount.unwrap_or(1))
        .await
        .map_err(|e| format!("Failed to buy product: {}", e))
}

#[tauri::command]
pub async fn psb_get_basic_sub_user(api_key: String, sub_type: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_basic_sub_user(&api_key, &sub_type)
        .await
        .map_err(|e| format!("Failed to get basic sub-user: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_get_sub_user(api_key: String, id: u32) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_sub_user(&api_key, id)
        .await
        .map_err(|e| format!("Failed to get sub-user: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_give_traffic(api_key: String, sub_user_id: u32, amount: f64) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_give_traffic(&api_key, sub_user_id, amount)
        .await
        .map_err(|e| format!("Failed to give traffic: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_take_traffic(api_key: String, sub_user_id: u32, amount: f64) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_take_traffic(&api_key, sub_user_id, amount)
        .await
        .map_err(|e| format!("Failed to take traffic: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_delete_sub_user(api_key: String, sub_user_id: u32) -> Result<String, String> {
    let client = ProxyApiClient::new();
    client
        .psb_delete_sub_user(&api_key, sub_user_id)
        .await
        .map_err(|e| format!("Failed to delete sub-user: {}", e))
}

#[tauri::command]
pub async fn psb_get_pool_data(api_key: String, pool: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    client
        .psb_get_pool_data(&api_key, &pool)
        .await
        .map_err(|e| format!("Failed to get pool data: {}", e))
}

#[tauri::command]
pub async fn psb_get_countries(api_key: String, pool: String, sub_type: Option<String>) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_countries(&api_key, &pool, sub_type.as_deref())
        .await
        .map_err(|e| format!("Failed to get countries: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_get_formats(api_key: String, pool: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_formats(&api_key, &pool)
        .await
        .map_err(|e| format!("Failed to get formats: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_get_hostnames(api_key: String, pool: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_hostnames(&api_key, &pool)
        .await
        .map_err(|e| format!("Failed to get hostnames: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_get_protocols(api_key: String, pool: String) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    let result = client
        .psb_get_protocols(&api_key, &pool)
        .await
        .map_err(|e| format!("Failed to get protocols: {}", e))?;
    
    serde_json::to_value(result).map_err(|e| format!("Serialize error: {}", e))
}

#[tauri::command]
pub async fn psb_generate_proxy_list(
    api_key: String,
    pool: String,
    params: serde_json::Value,
) -> Result<Vec<String>, String> {
    let client = ProxyApiClient::new();
    client
        .psb_generate_proxy_list(&api_key, &pool, params)
        .await
        .map_err(|e| format!("Failed to generate proxy list: {}", e))
}

#[tauri::command]
pub async fn psb_add_whitelist_ip(
    api_key: String,
    pool: String,
    ip: String,
    sub_user_id: Option<u32>,
) -> Result<String, String> {
    let client = ProxyApiClient::new();
    client
        .psb_add_whitelist_ip(&api_key, &pool, &ip, sub_user_id)
        .await
        .map_err(|e| format!("Failed to add IP to whitelist: {}", e))
}

#[tauri::command]
pub async fn psb_get_whitelist(
    api_key: String,
    pool: String,
    sub_user_id: Option<u32>,
) -> Result<serde_json::Value, String> {
    let client = ProxyApiClient::new();
    client
        .psb_get_whitelist(&api_key, &pool, sub_user_id)
        .await
        .map_err(|e| format!("Failed to get whitelist: {}", e))
}

#[tauri::command]
pub async fn psb_remove_whitelist_ip(
    api_key: String,
    pool: String,
    ip: String,
    sub_user_id: Option<u32>,
) -> Result<String, String> {
    let client = ProxyApiClient::new();
    client
        .psb_remove_whitelist_ip(&api_key, &pool, &ip, sub_user_id)
        .await
        .map_err(|e| format!("Failed to remove IP from whitelist: {}", e))
}

#[tauri::command]
pub async fn psb_get_my_ip() -> Result<String, String> {
    let client = ProxyApiClient::new();
    client
        .psb_get_my_ip()
        .await
        .map_err(|e| format!("Failed to get IP: {}", e))
}

#[tauri::command]
pub async fn psb_import_proxy(
    proxy_str: String,
    protocol: Option<String>,
    country_code: Option<String>,
    storage: State<'_, Arc<Storage>>,
) -> Result<(), String> {
    // Parse the proxy string: host:port:login:password or host:port@login:password
    let parts: Vec<&str> = proxy_str.split(':').collect();
    let (host, port, username, password) = if parts.len() >= 4 {
        (parts[0].to_string(), parts[1].parse::<u16>().unwrap_or(0), Some(parts[2].to_string()), Some(parts[3].to_string()))
    } else if parts.len() >= 2 {
        (parts[0].to_string(), parts[1].parse::<u16>().unwrap_or(0), None, None)
    } else {
        (proxy_str.clone(), 0u16, None, None)
    };

    let proto = protocol.unwrap_or_else(|| "http".to_string());
    
    let formatted = if let (Some(ref u), Some(ref p)) = (&username, &password) {
        format!("{}://{}:{}@{}:{}", proto, u, p, host, port)
    } else {
        format!("{}://{}:{}", proto, host, port)
    };

    let proxy = Proxy {
        proxy_str: formatted,
        protocol: proto,
        host,
        port,
        username,
        password,
        country: country_code,
        city: None,
        checked: false,
        last_check: None,
        latency: None,
    };
    
    // Use force save to allow duplicate proxy strings (PSB rotating proxies return identical strings)
    storage
        .save_proxy_force(proxy)
        .map_err(|e| format!("Failed to save proxy: {}", e))
}


// ============================================================================
// PSB STATIC PROXY COMMANDS
// ============================================================================

#[tauri::command]
pub async fn psb_static_package_details(api_key: String, product_id: u32) -> Result<serde_json::Value, String> {
    ProxyApiClient::new().psb_static_package_details(&api_key, product_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn psb_static_subscriptions(api_key: String) -> Result<serde_json::Value, String> {
    ProxyApiClient::new().psb_static_subscriptions(&api_key).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn psb_static_buy(
    api_key: String,
    product_id: u32,
    purpose_id: u32,
    country: String,
    package_count: u32,
    auto_renewal: bool,
    usage_description: Option<String>,
) -> Result<serde_json::Value, String> {
    ProxyApiClient::new()
        .psb_static_buy(&api_key, product_id, purpose_id, &country, package_count, auto_renewal, usage_description.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn psb_static_swap(api_key: String, id: u32) -> Result<serde_json::Value, String> {
    ProxyApiClient::new().psb_static_swap(&api_key, id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn psb_static_renew(api_key: String, id: u32) -> Result<serde_json::Value, String> {
    ProxyApiClient::new().psb_static_renew(&api_key, id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn psb_static_set_auto_renewal(api_key: String, id: u32, enabled: bool) -> Result<serde_json::Value, String> {
    ProxyApiClient::new().psb_static_set_auto_renewal(&api_key, id, enabled).await.map_err(|e| e.to_string())
}
