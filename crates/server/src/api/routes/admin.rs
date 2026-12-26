//! The routes under `/admin`, which only admins and the owner pass
//! (`authenticate::require_admin`).

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post, put};

use crate::api::{AppState, accounts, audit, duplicates, invites, password, plugins, scans};

/// Every route under `/admin`.
pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/admin/plugins",
            // A plugin file may be larger than the default limit on a request body.
            get(plugins::list)
                .post(plugins::install)
                .layer(DefaultBodyLimit::max(jewelcase_plugins::MAX_SIZE)),
        )
        .route("/admin/plugins/{plugin_id}", get(plugins::get).delete(plugins::uninstall))
        .route("/admin/plugins/{plugin_id}/permissions", put(plugins::set_permissions))
        .route(
            "/admin/plugins/{plugin_id}/exemptions/{host}",
            put(plugins::exempt).delete(plugins::unexempt),
        )
        .route("/admin/plugins/{plugin_id}/libraries/{library_id}", put(plugins::set_enabled))
        .route("/admin/plugins/{plugin_id}/run", post(plugins::run))
        .route(
            "/admin/plugins/{plugin_id}/settings",
            get(plugins::get_settings).put(plugins::set_settings),
        )
        .route("/admin/libraries/{library_id}/scans", get(scans::list).post(scans::start))
        .route("/admin/libraries/{library_id}/duplicates", get(duplicates::list))
        .route("/admin/users", get(accounts::list))
        .route("/admin/users/library-access", post(accounts::access::change))
        .route("/admin/users/{user_id}/libraries", put(accounts::access::set))
        .route("/admin/users/{user_id}/status", put(accounts::status::set))
        .route("/admin/users/{user_id}/role", put(accounts::roles::set))
        .route("/admin/users/{user_id}/delete", post(accounts::delete::delete))
        .route(
            "/admin/users/{user_id}/devices",
            get(accounts::devices::list).delete(accounts::devices::sign_out_all),
        )
        .route("/admin/users/{user_id}/devices/{device_id}", delete(accounts::devices::sign_out))
        .route("/admin/ownership-transfer", post(accounts::transfer::transfer))
        .route("/admin/audit-log", get(audit::list))
        .route("/admin/invites", get(invites::list))
        .route("/admin/invites/{invite_id}", delete(invites::revoke))
}

/// The routes under `/admin` that ignore `Idempotency-Key`, because they answer a code once.
pub fn unkeyed() -> Router<AppState> {
    Router::new()
        .route("/admin/invites", post(invites::create))
        .route("/admin/users/{user_id}/password-reset", post(password::reset::issue))
}
