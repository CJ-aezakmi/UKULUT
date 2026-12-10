use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub user_agent: String,
    pub screen_width: u32,
    pub screen_height: u32,
    pub timezone: String,
    pub lang: String,
    pub proxy: Option<String>,
    pub cookies: Option<String>,
    pub webgl: bool,
    pub vendor: String,
    pub cpu: u32,
    pub ram: u32,
    pub is_touch: bool,
    pub homepage: String,
}

impl Default for Profile {
    fn default() -> Self {
        Profile {
            name: String::from("Profile 1"),
            user_agent: String::from("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"),
            screen_width: 1920,
            screen_height: 1080,
            timezone: String::from("America/New_York"),
            lang: String::from("en-US"),
            proxy: None,
            cookies: None,
            webgl: true,
            vendor: String::from("Google Inc."),
            cpu: 8,
            ram: 8,
            is_touch: false,
            homepage: String::from("https://whoer.net"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Proxy {
    pub proxy_str: String,
    pub protocol: String,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub country: Option<String>,
    pub city: Option<String>,
    pub checked: bool,
    pub last_check: Option<String>,
    pub latency: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyCheckResult {
    pub status: String,
    pub proxy_str: String,
    pub country: String,
    pub city: String,
    pub ip: String,
    pub latency: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKey {
    pub service: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgCountry {
    pub id: u32,
    pub name: String,
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgState {
    pub id: u32,
    pub name: String,
    pub dir_country_id: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgCity {
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgResponse<T> {
    pub success: bool,
    /// String on errors, object (plan info, ports…) on success.
    pub message: Option<serde_json::Value>,
    pub data: Option<T>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgBalanceResponse {
    pub success: bool,
    /// API returns a number (e.g. -0.0231854338); older versions returned a string.
    pub balance: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgCountriesResponse {
    pub success: bool,
    pub countries: Vec<SXOrgCountry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgStatesResponse {
    pub success: bool,
    pub states: Vec<SXOrgState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgCitiesResponse {
    pub success: bool,
    pub cities: Vec<SXOrgCity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgProxyData {
    pub login: String,
    pub password: String,
    pub server: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SXOrgCreateProxyResponse {
    pub success: bool,
    pub message: Option<serde_json::Value>,
    pub data: Option<Vec<SXOrgProxyData>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeoInfo {
    pub country_code: String,
    pub city: Option<String>,
    pub timezone: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppState {
    pub api_keys: HashMap<String, String>,
    pub proxies: Vec<Proxy>,
    pub profiles: Vec<Profile>,
    pub proxy_cache: HashMap<String, ProxyCheckResult>,
}

impl Default for AppState {
    fn default() -> Self {
        AppState {
            api_keys: HashMap::new(),
            proxies: Vec::new(),
            profiles: Vec::new(),
            proxy_cache: HashMap::new(),
        }
    }
}

// ============================================================================
// PSB PROXY MODELS
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbSubUser {
    pub id: u32,
    pub data: PsbSubUserData,
    #[serde(rename = "type")]
    pub sub_type: String,
    pub user: u32,
    #[serde(rename = "createdAt")]
    pub created_at: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbSubUserData {
    pub subuser_id: Option<u32>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub traffic_available: Option<serde_json::Value>, // Can be string "1.00" or number
    pub traffic_used: Option<serde_json::Value>,
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbSubUsersListResponse {
    pub data: Vec<PsbSubUser>,
    pub meta: PsbPaginationMeta,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbPaginationMeta {
    #[serde(rename = "currentPage")]
    pub current_page: u32,
    #[serde(rename = "pageSize")]
    pub page_size: u32,
    #[serde(rename = "totalPages")]
    pub total_pages: u32,
    #[serde(rename = "totalItems")]
    pub total_items: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbCountry {
    /// Pool 1 sends `country_code`/`country_name`, Pool 3 sends `code`/`name`.
    #[serde(alias = "code")]
    pub country_code: String,
    #[serde(alias = "name")]
    pub country_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbFormat {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbHostname {
    #[serde(rename = "type", default)]
    pub host_type: String,
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbProtocol {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbRotation {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbPoolData {
    pub available_hostnames: Option<Vec<PsbHostname>>,
    pub available_countries: Option<serde_json::Value>,
    pub available_protocols: Option<Vec<PsbProtocol>>,
    pub available_rotations: Option<Vec<PsbRotation>>,
    pub available_formats: Option<Vec<PsbFormat>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PsbTrafficStats {
    pub traffic_available: Option<serde_json::Value>,
    pub traffic_used: Option<serde_json::Value>,
}

#[cfg(test)]
mod psb_shape_tests {
    use super::*;

    #[test]
    fn psb_country_accepts_pool1_and_pool3_shapes() {
        let p1: Vec<PsbCountry> = serde_json::from_str(r#"[{"country_code":"us","country_name":"United States"}]"#).unwrap();
        let p3: Vec<PsbCountry> = serde_json::from_str(r#"[{"code":"DE","name":"Germany"}]"#).unwrap();
        assert_eq!((p1[0].country_code.as_str(), p3[0].country_code.as_str()), ("us", "DE"));
        assert_eq!(p3[0].country_name, "Germany");
        let h: PsbHostname = serde_json::from_str(r#"{"name":"gw","value":"gw.psbproxy.io"}"#).unwrap();
        assert_eq!(h.value, "gw.psbproxy.io");
    }
}
