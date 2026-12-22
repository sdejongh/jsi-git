//! Authenticated HTTP transport.
//!
//! The token is only ever sent to the origin of the API base URL: every request
//! URL is built from that base, pagination links only contribute their query
//! string, and redirects are followed by hand and never leave the origin.

use std::error::Error as _;
use std::sync::RwLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, LINK, LOCATION};
use reqwest::{Method, StatusCode, redirect};
use serde::de::DeserializeOwned;
use serde_json::Value;
use url::Url;

use crate::auth::Credential;
use crate::error::{ForgeError, Result};
use crate::model::{Listing, Page};

const USER_AGENT: &str = "jsi-git";
const MAX_REDIRECTS: usize = 5;
/// Bound on listings that are read entirely (commits, files, comments...).
const MAX_PAGES: usize = 50;

/// How a platform expects the token.
#[derive(Debug, Clone, Copy)]
pub(crate) enum AuthStyle {
    /// `Authorization: Bearer <token>`
    Bearer,
    /// `Authorization: token <token>`
    Token,
    /// `PRIVATE-TOKEN: <token>`
    PrivateToken,
}

#[derive(Debug)]
pub(crate) struct Response {
    pub headers: HeaderMap,
    body: Vec<u8>,
}

#[derive(Debug)]
pub(crate) struct Http {
    client: reqwest::Client,
    base: Url,
    style: AuthStyle,
    extra: Vec<(&'static str, &'static str)>,
    page_size_param: &'static str,
    credential: RwLock<Credential>,
}

/// Parses and checks a server URL. Plain HTTP is only accepted on the local
/// machine, or when the user explicitly allows it, as it exposes the token.
pub(crate) fn parse_base_url(value: &str, allow_insecure_http: bool) -> Result<Url> {
    let url = Url::parse(value.trim())
        .map_err(|error| ForgeError::config(format!("invalid server URL: {error}")))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ForgeError::config(
            "the server URL must not contain credentials",
        ));
    }
    if url.host_str().is_none() || url.query().is_some() || url.fragment().is_some() {
        return Err(ForgeError::config("invalid server URL"));
    }
    match url.scheme() {
        "https" => Ok(url),
        "http" if allow_insecure_http || is_loopback(&url) => Ok(url),
        "http" => Err(ForgeError::config(
            "plain HTTP would send the token unencrypted; use https",
        )),
        _ => Err(ForgeError::config("the server URL must use https")),
    }
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(domain)) => domain == "localhost",
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// A client that never follows redirects by itself. Proxies come from the
/// environment (`HTTPS_PROXY`, `NO_PROXY`...) and the system settings.
pub(crate) fn build_client(base: &Url) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(redirect::Policy::none())
        .referer(false)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60));
    if is_loopback(base) {
        builder = builder.no_proxy();
    }
    builder.build().map_err(transport_error)
}

impl Http {
    pub fn new(
        base: Url,
        style: AuthStyle,
        extra: Vec<(&'static str, &'static str)>,
        page_size_param: &'static str,
        credential: Credential,
    ) -> Result<Self> {
        Ok(Self {
            client: build_client(&base)?,
            base,
            style,
            extra,
            page_size_param,
            credential: RwLock::new(credential),
        })
    }

    pub fn set_credential(&self, credential: Credential) {
        *self
            .credential
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = credential;
    }

    fn credential(&self) -> Credential {
        self.credential
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Appends path segments to the base URL. A `/` inside a segment is encoded.
    pub fn url(&self, segments: &[&str]) -> Url {
        let mut url = self.base.clone();
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(segments);
        }
        url
    }

    /// The GraphQL API of GitHub is next to the REST one: `api.github.com/graphql`, or
    /// `/api/graphql` beside `/api/v3` on an Enterprise Server.
    pub fn graphql_url(&self) -> Url {
        let mut url = self.base.clone();
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty();
            if self.base.path().trim_end_matches('/').ends_with("/v3") {
                path.pop();
            }
            path.push("graphql");
        }
        url
    }

    pub fn url_with(&self, segments: &[&str], query: &[(&str, &str)]) -> Url {
        let mut url = self.url(segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        url
    }

    fn auth_header(&self) -> Result<(HeaderName, HeaderValue)> {
        let credential = self.credential();
        let token = credential.secret().expose();
        let (name, value) = match self.style {
            AuthStyle::Bearer => ("authorization", format!("Bearer {token}")),
            AuthStyle::Token => ("authorization", format!("token {token}")),
            AuthStyle::PrivateToken => ("private-token", token.to_owned()),
        };
        let mut value = HeaderValue::from_str(&value)
            .map_err(|_| ForgeError::config("the token contains invalid characters"))?;
        value.set_sensitive(true);
        Ok((HeaderName::from_static(name), value))
    }

    /// Removes the token from text coming from the server.
    pub fn scrub(&self, text: &str) -> String {
        let credential = self.credential();
        let token = credential.secret().expose();
        let text = if token.is_empty() {
            text.to_owned()
        } else {
            text.replace(token, "***")
        };
        match text.char_indices().nth(500) {
            Some((end, _)) => format!("{}...", &text[..end]),
            None => text,
        }
    }

    pub async fn send(&self, method: Method, url: Url, body: Option<&Value>) -> Result<Response> {
        let mut url = url;
        for _ in 0..=MAX_REDIRECTS {
            let (auth_name, auth_value) = self.auth_header()?;
            let mut request = self
                .client
                .request(method.clone(), url.clone())
                .header(ACCEPT, "application/json")
                .header(auth_name, auth_value);
            for (name, value) in &self.extra {
                request = request.header(*name, *value);
            }
            if let Some(body) = body {
                request = request
                    .header(CONTENT_TYPE, "application/json")
                    .body(body.to_string());
            }
            let response = request.send().await.map_err(transport_error)?;
            let status = response.status();
            let headers = response.headers().clone();
            if status.is_redirection() {
                url = self.redirect_target(&method, status, &url, &headers)?;
                continue;
            }
            let body = response.bytes().await.map_err(transport_error)?.to_vec();
            if status.is_success() {
                return Ok(Response { headers, body });
            }
            return Err(self.error_from(status, &headers, &body));
        }
        Err(ForgeError::UnexpectedResponse {
            status: None,
            message: "too many redirects".into(),
        })
    }

    fn redirect_target(
        &self,
        method: &Method,
        status: StatusCode,
        from: &Url,
        headers: &HeaderMap,
    ) -> Result<Url> {
        let refuse = |message: String| ForgeError::UnexpectedResponse {
            status: Some(status.as_u16()),
            message,
        };
        let target = headers
            .get(LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|location| from.join(location).ok())
            .ok_or_else(|| refuse("redirect without a usable location".into()))?;
        if target.origin() != self.base.origin() {
            let host = target.host_str().unwrap_or("?");
            return Err(refuse(format!(
                "refused to follow a redirect to another origin ({}://{host}); check the server URL",
                target.scheme()
            )));
        }
        // 301, 302 and 303 would turn a write into a read.
        let keeps_method = matches!(
            status,
            StatusCode::TEMPORARY_REDIRECT | StatusCode::PERMANENT_REDIRECT
        );
        if method != Method::GET && !keeps_method {
            return Err(refuse("the server redirected a write request".into()));
        }
        Ok(target)
    }

    fn error_from(&self, status: StatusCode, headers: &HeaderMap, body: &[u8]) -> ForgeError {
        let json: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let mut details = Vec::new();
        for key in ["message", "error_description", "error", "errors"] {
            if let Some(value) = json.get(key) {
                flatten_messages(value, "", &mut details);
            }
        }
        let details: Vec<String> = details.iter().map(|d| self.scrub(d)).collect();
        let message = details.first().cloned().unwrap_or_else(|| {
            status
                .canonical_reason()
                .unwrap_or("request failed")
                .to_owned()
        });
        let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
        let number = |name: &str| header(name).and_then(|v| v.trim().parse::<u64>().ok());
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let exhausted = header("x-ratelimit-remaining") == Some("0")
            || header("ratelimit-remaining") == Some("0");
        let retry_after = number("retry-after");
        let rate_limited = status == StatusCode::TOO_MANY_REQUESTS
            || (status == StatusCode::FORBIDDEN
                && (exhausted
                    || retry_after.is_some()
                    || message.to_ascii_lowercase().contains("rate limit")));
        if rate_limited {
            let reset_at = retry_after
                .map(|seconds| now + seconds)
                .or_else(|| number("x-ratelimit-reset").or_else(|| number("ratelimit-reset")));
            return ForgeError::RateLimited { message, reset_at };
        }

        match status.as_u16() {
            401 => ForgeError::Unauthorized { message },
            403 => ForgeError::Forbidden {
                required_scopes: required_scopes(headers, &json, &details),
                message,
            },
            404 => ForgeError::NotFound { message },
            405 | 406 | 409 => ForgeError::Conflict { message },
            400 | 412 | 413 | 422 | 423 => ForgeError::Validation { message, details },
            code => ForgeError::UnexpectedResponse {
                status: Some(code),
                message,
            },
        }
    }

    pub fn parse<T: DeserializeOwned>(&self, response: &Response) -> Result<T> {
        serde_json::from_slice(&response.body).map_err(|error| ForgeError::UnexpectedResponse {
            status: None,
            message: self.scrub(&format!("invalid response from the server: {error}")),
        })
    }

    pub async fn get<T: DeserializeOwned>(&self, url: Url) -> Result<T> {
        let response = self.send(Method::GET, url, None).await?;
        self.parse(&response)
    }

    pub async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        url: Url,
        body: &Value,
    ) -> Result<T> {
        let response = self.send(method, url, Some(body)).await?;
        self.parse(&response)
    }

    /// A request whose response body does not matter.
    pub async fn execute(&self, method: Method, url: Url, body: Option<&Value>) -> Result<()> {
        self.send(method, url, body).await.map(drop)
    }

    /// Reads one page. `cursor` is the query string of the `next` link of the
    /// previous page; the rest of that link is ignored.
    pub async fn get_page<T: DeserializeOwned>(
        &self,
        mut url: Url,
        cursor: Option<&str>,
        per_page: Option<u32>,
    ) -> Result<(T, Option<String>)> {
        match cursor {
            Some(cursor) => url.set_query(Some(cursor)),
            None => {
                let size = per_page.unwrap_or(30).clamp(1, 100).to_string();
                url.query_pairs_mut()
                    .append_pair(self.page_size_param, &size);
            }
        }
        let response = self.send(Method::GET, url, None).await?;
        let next = next_cursor(&response.headers);
        Ok((self.parse(&response)?, next))
    }

    pub async fn page<T: DeserializeOwned, U>(
        &self,
        url: Url,
        cursor: Option<&str>,
        per_page: Option<u32>,
        convert: impl Fn(T) -> U,
    ) -> Result<Page<U>> {
        let (items, next): (Option<Vec<T>>, _) = self.get_page(url, cursor, per_page).await?;
        Ok(Page {
            items: items.unwrap_or_default().into_iter().map(convert).collect(),
            next,
        })
    }

    /// Follows every page of a listing, `extract` taking the items out of a page.
    pub async fn all_wrapped<W: DeserializeOwned, T>(
        &self,
        url: Url,
        extract: impl Fn(W) -> Vec<T>,
    ) -> Result<Listing<T>> {
        let mut items = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let (page, next): (W, _) = self
                .get_page(url.clone(), cursor.as_deref(), Some(100))
                .await?;
            items.extend(extract(page));
            match next {
                Some(next) => cursor = Some(next),
                None => {
                    cursor = None;
                    break;
                }
            }
        }
        Ok(Listing {
            items,
            truncated: cursor.is_some(),
        })
    }

    pub async fn all<T: DeserializeOwned>(&self, url: Url) -> Result<Listing<T>> {
        self.all_wrapped(url, |page: Option<Vec<T>>| page.unwrap_or_default())
            .await
    }
}

fn next_cursor(headers: &HeaderMap) -> Option<String> {
    let links = headers.get_all(LINK).iter().filter_map(|v| v.to_str().ok());
    for link in links {
        // Split on '<' rather than ',', which may appear inside a URL.
        for part in link.split('<').skip(1) {
            let Some((target, params)) = part.split_once('>') else {
                continue;
            };
            if params.contains("rel=\"next\"") {
                let (_, query) = target.split_once('?')?;
                return Some(query.to_owned());
            }
        }
    }
    None
}

/// Turns the many shapes of platform error messages into plain strings.
fn flatten_messages(value: &Value, prefix: &str, out: &mut Vec<String>) {
    match value {
        Value::String(text) if !text.is_empty() => out.push(format!("{prefix}{text}")),
        Value::Array(items) => {
            for item in items {
                flatten_messages(item, prefix, out);
            }
        }
        Value::Object(map) => {
            if let Some(Value::String(message)) = map.get("message") {
                out.push(format!("{prefix}{message}"));
            } else if let (Some(Value::String(field)), Some(Value::String(code))) =
                (map.get("field"), map.get("code"))
            {
                out.push(format!("{prefix}{field}: {code}"));
            } else {
                for (key, item) in map {
                    flatten_messages(item, &format!("{prefix}{key}: "), out);
                }
            }
        }
        _ => {}
    }
}

fn required_scopes(headers: &HeaderMap, json: &Value, details: &[String]) -> Vec<String> {
    let list = |text: &str| -> Vec<String> {
        text.split([',', ' '])
            .filter(|scope| !scope.is_empty())
            .map(str::to_owned)
            .collect()
    };
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    // GitHub: only classic tokens report their scopes.
    if let (Some(accepted), Some(granted)) =
        (header("x-accepted-oauth-scopes"), header("x-oauth-scopes"))
    {
        let (accepted, granted) = (list(accepted), list(granted));
        if !accepted.iter().any(|scope| granted.contains(scope)) {
            return accepted;
        }
    }
    // GitLab
    if json.get("error").and_then(Value::as_str) == Some("insufficient_scope")
        && let Some(scope) = json.get("scope").and_then(Value::as_str)
    {
        return list(scope);
    }
    // Gitea and Forgejo: "... required scope(s): [read:user]"
    details
        .iter()
        .find_map(|detail| {
            let (_, rest) = detail.split_once("required scope(s): [")?;
            Some(list(rest.split_once(']')?.0))
        })
        .unwrap_or_default()
}

/// Classifies a transport failure. The URL is removed from the message.
pub(crate) fn transport_error(error: reqwest::Error) -> ForgeError {
    let error = error.without_url();
    let mut message = error.to_string();
    let mut tls = false;
    let mut source = error.source();
    while let Some(cause) = source {
        let text = cause.to_string();
        let debug = format!("{cause:?}").to_ascii_lowercase();
        tls |=
            debug.contains("certificate") || debug.contains("tls") || debug.contains("handshake");
        message = format!("{message}: {text}");
        source = cause.source();
    }
    if tls {
        ForgeError::Tls { message }
    } else {
        ForgeError::Network { message }
    }
}

/// Rejects repository references that could change the meaning of a path.
pub(crate) fn check_repo(owner: &str, name: &str) -> Result<()> {
    let valid = |s: &str| !s.is_empty() && s != "." && s != "..";
    if owner.split('/').all(valid) && valid(name) && !name.contains('/') {
        Ok(())
    } else {
        Err(ForgeError::validation("invalid repository owner or name"))
    }
}

/// Same, for a commit id or ref used as a path segment.
pub(crate) fn check_segment(value: &str) -> Result<()> {
    if value.is_empty() || value == "." || value == ".." {
        Err(ForgeError::validation("invalid commit or ref"))
    } else {
        Ok(())
    }
}
