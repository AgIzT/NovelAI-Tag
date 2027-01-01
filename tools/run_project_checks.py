"""Run a small, reviewed allowlist of local checks; never publish or deploy.

Use --list to inspect the selected scope and side effects without creating files.
This is an orchestrator, not an OS sandbox or a claim of complete project coverage.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
import uuid


ROOT = Path(__file__).resolve().parents[1]
STATES = ("PASS", "FAIL", "SKIP", "BLOCKED")
KNOWN_BASELINE_LIMITS = (
    "search_benchmark: current implementation measurements require private local data; public synthetic semantics run in ci. No improvement is inferred.",
    "search_legacy_comparison: legacy/current recall sets must match before timing; semantic differences remain BLOCKED, never a successful performance comparison.",
)
LIMITATIONS = (
    "Only the named checks ran. This is not a full regression, browser/device acceptance, production audit or performance improvement claim.",
    "Node assertion scripts report script completion only; their internal assertion/case counts are unknown.",
    "The allowlist was reviewed for local fixtures. Environment cleaning is not an OS filesystem/network sandbox; re-review scripts and imports when changed.",
    "Memory/fake bindings and SQLite do not validate Cloudflare concurrency, limits, credentials, deployed configuration or monitoring.",
    "Reports may contain local paths and test output. Baseline reports also identify private-data paths; keep them out of public artifacts.",
)


@dataclass(frozen=True)
class Check:
    id: str
    runtime: str
    args: tuple[str, ...]
    inputs: tuple[str, ...]
    marker: str = ""
    parser: str = "marker"
    timeout: float = 90
    required: bool = True
    platform: str = "any"
    sqlite: bool = False
    private_data: bool = False
    read: str = "Listed source files and in-memory public fixtures"
    write: str = "No business files; runner writes report and logs"
    network: str = "None in reviewed test paths; not enforced by an OS sandbox"
    source_trees: tuple[str, ...] = ()
    credentials: str = "None; child does not inherit credentials or proxy configuration"
    blocked_marker: str = ""


# This is the single execution allowlist. Never discover test_* or maintenance tools.
PANEL_TREES = ("submissions-ui/src", "site/assets/community/generated")
PANEL_INPUTS = ("admin-ui/build.mjs", "admin-ui/package.json", "admin-ui/package-lock.json",
                "admin-ui/panels.json", "admin-ui/panels.generated.json", "admin-ui/panels.mjs")
MEDIA_SYNC_INPUTS = ("tools/sync_r2.py", "tools/card_images.py", "tools/r2_http_pool.py",
                     "tools/publish_takedowns.py", "tools/r2_data_protocol.py")
EDITOR_INPUTS = ("tools/test_edit_server.py", "tools/edit_server.py", "tools/local_launcher.py",
                 "tools/preview_server.py", "tools/preview_accounts.py", "tools/site_shell.py",
                 "tools/codex_note_pack.py", "tools/local_edition_version.py", "tools/sd_metadata_inspector.py")
R2_RELEASE_INPUTS = MEDIA_SYNC_INPUTS + (
    "tools/publish_data_r2.py", "tools/publish_data_r2_v2.py", "tools/publish_history.py",
    "tools/build_artist_styles.py", "tools/artist_style_labels.py", "tools/nai_default_tags.py",
    "tools/build_share_index.py", "tools/style_return_index.py", "tools/codex_note_pack.py",
    "tools/r2_data_snapshot.py", "tools/r2_local_client.py",
    "tools/r2_cas_experiment/__init__.py", "tools/r2_cas_experiment/store.py",
    "tools/r2_cas_experiment/publisher.py", "tools/r2_cas_experiment/protocol.py",
)
R2_READER_INPUTS = ("site/assets/data-release.js", "functions/_atlas_data.js")
ACCOUNT_INPUTS = (
    "tools/account-test-harness.mjs", "tools/sqlite-d1-test-harness.mjs", "tools/memory-r2-test-harness.mjs",
    "migrations-users/0001_accounts.sql", "migrations-users/0002_favorites_sync.sql", "migrations-users/0003_account_numbers.sql",
    "migrations-users/0004_sync_read_costs.sql", "migrations-users/0005_account_deletions.sql", "migrations-users/0006_account_profiles.sql",
    "migrations-users/0007_account_profile_url.sql", "migrations-users/0008_admin_link.sql", "migrations-users/0009_retired_numbers.sql",
    "migrations-users/0010_bound_2026.sql",
    "functions/_account.js", "functions/_sync.js", "functions/_sync_http.js", "functions/_engagements.js", "functions/_lib.js", "functions/_community-hub.js",
    "functions/api/account/code.js", "functions/api/account/login.js", "functions/api/account/me.js",
    "functions/api/account/logout.js", "functions/api/account/email.js", "functions/api/account/delete.js",
    "functions/api/community-avatar/[uid].js",
    "functions/_account-profile.js", "functions/_account-avatar-image.js", "site/assets/app/account-profile.js",
    "functions/api/sync/push.js", "functions/api/sync/pull.js", "functions/api/sync/snapshots/index.js",
    "functions/api/sync/snapshots/[day].js", "workers/account-mailer/worker.js",
)
MODERATION_INPUTS = (
    "functions/_community-withdrawal.js", "functions/_community-public-sync.js",
    "functions/_community-fields.js", "functions/_community-return-links.js",
    "migrations/0013_community_public_sync.sql",
    "tools/memory-r2-test-harness.mjs", "tools/sqlite-d1-test-harness.mjs",
    "site/assets/community/constants.js",
    "functions/_record-store.js", "functions/_record-index.js", "functions/_lib.js", "functions/_community-hub.js", "functions/_community-preview-media.js", "functions/_community-review-hints.js",
    "functions/_community-amendment.js", "functions/_feedback.js", "functions/_feedback-list.js",
    "functions/_submission_guards.js", "functions/_engagements.js", "functions/_params_core.js",
    "functions/model-taxonomy.js", "site/assets/community/model-taxonomy.js",
    "functions/api/submit.js", "functions/api/submit-upload.js", "functions/_submission_uploads.js", "functions/_params_stream.js",
    "site/assets/community/submission-limits.js", "functions/api/feedback.js", "functions/api/feedback-public.js",
    "functions/api/community.js", "functions/api/community-likes/[id].js",
    "functions/api/admin/community/[[path]].js", "functions/api/admin/feedback.js",
    "functions/api/admin/feedback-decide.js", "functions/api/admin/feedback-delete.js",
    "migrations/0001_community_likes.sql", "migrations/0002_engagement_tombstones.sql",
    "migrations/0003_favorites_pickup.sql", "migrations/0004_submission_guards.sql",
    "migrations/0005_site_metrics.sql", "migrations/0008_community_submit_rate.sql",
    "functions/_store.js", "migrations/0009_submissions_feedback.sql", "tools/store-test-env.mjs",
    "functions/_admin-community.js", "functions/_admin-ops.js", "migrations/0010_admin_ops.sql",
)
ATLAS_RESULT_INPUTS = (
    "tools/atlas-module-fixture.mjs", "site/assets/app/search-results.js", "site/assets/app/view-results.js",
    "site/assets/app/search-state.js", "site/assets/app/browse-state.js", "site/assets/app/pending-search.js",
    "site/assets/app/community-codex.js",
)
COMMUNITY_AI_INPUTS = (
    "tools/ai-test-env.mjs", "tools/store-test-env.mjs", "tools/sqlite-d1-test-harness.mjs",
    "functions/_ai-config.js", "functions/_ai-models.js", "functions/_ai-runner.js",
    "functions/_zh-words.js",
    "functions/api/admin/v2/[[path]].js", "functions/api/ai/[[path]].js", "functions/api/community-zh.js",
    "migrations/0014_ai_models.sql", "migrations/0016_community_zh.sql", "migrations/0018_zh_words.sql", "functions/_community-public-sync.js",
) + MODERATION_INPUTS

CHECKS = (
    Check("stable_entry_ids", "python", ("-B", "-m", "unittest", "tools.test_edit_server.StableEntryIdTest"),
          EDITOR_INPUTS, parser="unittest",
          write="Synthetic temporary books, ID high-water metadata and rollback backups only"),
    Check("edit_server", "python", ("-B", "-m", "unittest", "tools.test_edit_server", "tools.test_preview_server"),
          EDITOR_INPUTS + ("tools/test_preview_server.py",), parser="unittest", timeout=120,
          write="Synthetic temporary books, images, backups and local editor fixtures only",
          network="Ephemeral loopback HTTP smoke fixtures only; no external service requests"),
    Check("params_inflate_budget", "node", ("tools/test_params_inflate_budget.mjs",),
          ("tools/test_params_inflate_budget.mjs", "functions/_params_core.js", "site/assets/community/params-core.js"),
          r"^params inflate budget: PASS \([1-9][0-9]*/[1-9][0-9]*\)$",
          read="Synthetic PNG chunks and controlled decompression streams; no media or network"),
    Check("model_taxonomy", "node", ("tools/test_model_taxonomy.mjs",),
          ("tools/test_model_taxonomy.mjs", "functions/_params_core.js", "functions/model-taxonomy.js",
           "site/assets/community/model-taxonomy.js", "site/assets/community/constants.js"),
          r"^model taxonomy: PASS ",
          read="Synthetic NovelAI, ComfyUI and webui metadata fields; no media or network"),
    Check("feedback_pagination", "node", ("tools/test_feedback_pagination.mjs",),
          ("tools/test_feedback_pagination.mjs",) + MODERATION_INPUTS,
          r"^feedback pagination: PASS \([1-9][0-9]*/[1-9][0-9]*\)$",
          read="Synthetic R2 metadata, encrypted list index and bounded feedback page fixtures"),
    Check("feedback_pagination_ui", "node", ("--experimental-vm-modules", "tools/test_feedback_pagination_ui.mjs"),
          ("tools/test_feedback_pagination_ui.mjs", "site/assets/admin/actions.js", "site/assets/admin/api.js",
           "site/assets/admin/render.js", "site/assets/admin/state.js", "site/assets/admin/editor.js",
           "site/assets/app/feedback-progress.js"),
          r"^feedback pagination UI: PASS \([1-9][0-9]*/[1-9][0-9]*\)$",
          read="Actual admin action/render/API modules; synthetic DOM, editor inputs and controlled fetch"),
    Check("category_order", "node", ("tools/test_category_order.mjs",),
          ("tools/test_category_order.mjs", *ATLAS_RESULT_INPUTS, "site/assets/app/category-order.js",
           "site/assets/app/data.js", "site/assets/app/search.js"),
          r"^category order: PASS$", read="In-memory directory order, filtering and relevance fixtures"),
    Check("atlas_access", "node", ("tools/test_access.mjs",),
          ("tools/test_access.mjs", "site/assets/app/access.js", "site/assets/app/state.js"),
          r"^access tests passed$"),
    Check("atlas_access_runtime", "node", ("tools/test_atlas_access_runtime.mjs",),
          ("tools/test_atlas_access_runtime.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/access.js",
           "site/assets/app/lightbox.js", "site/assets/app/report.js", "site/assets/app/ui.js",
           "site/assets/app/search-state.js", "site/assets/app/book-navigation.js", "site/assets/app/view-navigation.js"),
          r"^atlas access runtime: all tests passed$", read="Permission changes and delayed actions with synthetic DOM and I/O"),
    Check("favorites_view", "node", ("tools/test_favorites_view.mjs",),
          ("tools/test_favorites_view.mjs", "site/assets/app/favorites-view.js", "site/assets/app/favorites-library-core.js",
           "site/assets/app/pending-search.js"),
          r"^favorites view filters/counts/undo: all tests passed$",
          read="Favorite scope, folder order, counts and undo with synthetic entries"),
    Check("favorites_runtime", "node", ("tools/test_favorites_runtime.mjs",),
          ("tools/test_favorites_runtime.mjs", "tools/favorites-library-test-loader.mjs", "site/assets/app/favorites.js",
           "tools/atlas-module-fixture.mjs", "site/assets/app/access.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js",
           "site/assets/app/favorites-backup-core.js"),
          r"^favorites runtime: all tests passed$", read="In-memory favorite updates with fake buttons and storage"),
    Check("entry_aliases", "node", ("tools/test_entry_aliases.mjs",),
          ("tools/test_entry_aliases.mjs", "site/assets/app/favorites.js", "site/assets/app/fav-codex.js",
           "site/assets/app/router.js", "site/assets/app/data.js", "site/assets/app/community-codex.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js", "functions/_share.js"),
          r"^entry aliases: six legacy favorites merge, wall/unfavorite, five deep links and gated share canonicals passed$",
          read="Synthetic aliases, in-memory favorites, deep links and share fixtures"),
    Check("view_results", "node", ("tools/test_view_results.mjs",),
          ("tools/test_view_results.mjs", "site/assets/app/access-view.js", "site/assets/app/view-results.js",
           "site/assets/app/access.js", "site/assets/app/search.js", "site/assets/app/artist-style.js"),
          r"^view results: PASS$",
          read="Isolated access snapshots and complete ordered result sets, synthetic entries only"),
    Check("browse_state", "node", ("tools/test_browse_state.mjs",),
          ("tools/test_browse_state.mjs", "site/assets/app/browse-state.js", "site/assets/app/state.js",
           "site/assets/app/view-navigation.js",
           "site/assets/app/data.js", "site/assets/app/access.js", "site/assets/app/codex-route-compat.js"),
          r"^browse state: PASS$",
          read="Native browse actions with synthetic paths, update batches and access changes"),
    Check("history_resume", "node", ("tools/test_history_resume.mjs",),
          ("tools/test_history_resume.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/history-route.js",
           "site/assets/app/browse-state.js", "site/assets/app/search-state.js", "site/assets/app/view-navigation.js",
           "site/assets/app/history.js",
           "site/assets/app/browser-history.js", "site/assets/app/router.js", "site/assets/app/data.js",
           "site/assets/app/favorites-view.js", "site/assets/app/site-search.js", "site/assets/app/state.js"),
          r"^history resume: PASS \([1-9][0-9]* cases\)$",
          read="Actual history script with controlled view promises/navigation and synthetic state/DOM"),
    Check("tag_relay_rail", "node", ("tools/test_tag_relay_rail.mjs",),
          ("tools/test_tag_relay_rail.mjs", "site/assets/app/tag-relay-rail.js",
           "site/assets/app/browser-history.js", "site/assets/app/modal.js", "site/assets/app/ui-motion.js", "site/assets/app/state.js"),
          r"^tag relay rail: PASS \([1-9][0-9]* cases\)$",
          read="Actual rail/ui-motion scripts with synthetic media query/focus/history and controlled WAAPI/layout lifecycle fixtures"),
    Check("browser_history", "node", ("tools/test_browser_history.mjs",),
          ("tools/test_browser_history.mjs", "site/assets/app/browser-history.js", "site/assets/app/view-navigation.js"), r"^browser history tests passed$"),
    Check("history_storage", "node", ("tools/test_history_storage.mjs",),
          ("tools/test_history_storage.mjs", "site/assets/app/history.js", "site/assets/app/favorites.js",
           "site/assets/app/state.js"), r"^history storage resilience tests passed$"),
    Check("resume_prompt", "node", ("tools/test_resume_prompt.mjs",),
          ("tools/test_resume_prompt.mjs", "site/assets/app/resume-prompt.js"), r"^resume prompt tests passed$"),
    Check("favorites_route", "node", ("tools/test_favorites_route.mjs",),
          ("tools/test_favorites_route.mjs", "site/assets/app/router.js", "site/assets/app/history.js",
           "site/assets/app/favorites-view.js", "site/assets/app/favorites-library-core.js"),
          r"^favorites route: folder codes, legacy paths, private capture and layered history passed$"),
    Check("modal_layers", "node", ("tools/test_modal_layers.mjs",),
          ("tools/test_modal_layers.mjs", "site/assets/app/modal.js", "site/assets/app/browser-history.js"),
          r"^modal layers regression: [1-9][0-9]* passed$"),
    Check("modal_dismiss", "node", ("tools/test_modal_dismiss.mjs",),
          ("tools/test_modal_dismiss.mjs", "site/assets/app/modal.js"), r"^modal dismiss regression: [1-9][0-9]* passed$"),
    Check("community_frontend", "node", ("tools/test_community_frontend.mjs",),
          ("tools/test_community_frontend.mjs", "site/assets/app/community-hub.js", "site/assets/app/community-codex.js",
           "site/assets/app/account-profile.js", "site/assets/community/constants.js",
           "site/assets/community/submit.js", "site/assets/community/compose-core.js", "site/assets/community/compose-files.js",
           "submissions-ui/src/composer/draft.js", "submissions-ui/src/return-choice.js",
           "site/assets/community/submission-limits.js", "site/assets/admin/api.js"),
          r"^community/admin frontend regressions: PASS$",
          read="Source contracts for community and administrator modules; synthetic DOM only"),
    Check("community_frontend_low_risk", "node", ("tools/test_community_frontend_low_risk.mjs",),
          ("tools/test_community_frontend_low_risk.mjs", "site/assets/community/utils.js", "site/assets/community/owner-records.js",
           "site/assets/community/submit.js", "site/assets/app/account-client.js", "site/assets/app/account-profile.js", "site/assets/app/account-slots.js",
           "site/assets/community/compose-files.js", "site/assets/community/compose-send.js", "site/assets/community/upload-client.js",
           "submissions-ui/src/composer/draft.js", "submissions-ui/src/return-choice.js",
           "site/assets/admin/actions.js", "site/assets/admin/api.js", "site/assets/admin/editor.js"),
          r"^community/admin frontend low-risk regressions: PASS$", read="Source contracts and inline synthetic fixtures"),
    Check("cache_buster", "python", ("-B", "tools/check_cache_buster.py"),
          ("tools/check_cache_buster.py", "site/index.html", "site/strings.html", "site/review.html"),
          r"^OK: no JS/CSS cache buster leftovers found\.$",
          read="Listed HTML plus site/assets/**/*.js and **/*.css (source only)"),
    Check("motion_tokens", "python", ("-B", "tools/check_motion_tokens.py"),
          ("tools/check_motion_tokens.py", "site/assets/tokens.css", "site/assets/styles.css", "site/assets/ui-kit.css",
           "site/assets/community-actions.css", "site/assets/community-composer.css", "site/assets/community-detail.css", "site/assets/community-hub.css",
           "site/assets/account.css", "site/assets/account-modal.css", "site/assets/bound-2026.css"),
          r"^OK: motion timing uses rhythm tokens\.$",
          read="tokens.css plus the stylesheets listed in check_motion_tokens.FILES (source only)"),
    Check("mobile_css", "python", ("-B", "tools/check_mobile_css.py"),
          ("tools/check_mobile_css.py", "tools/fixtures/mobile_css_baseline.json", "site/assets/styles.css", "site/assets/ui-kit.css",
           "site/assets/community-actions.css", "site/assets/community-composer.css", "site/assets/community-detail.css", "site/assets/community-hub.css",
           "site/assets/favorites-library.css", "site/assets/favorites-backup.css", "site/assets/artist-style.css", "site/assets/account.css", "site/assets/account-modal.css",
           "site/assets/bound-2026.css", "site/assets/tag-relay.css", "site/assets/admin2/admin.css"),
          r"^OK: no new mobile CSS findings \(known \d+\)\.$",
          read="site/assets/*.css and admin2/*.css except admin.css, edit.css, tokens.css; plus the baseline fixture (source only)"),
    Check("book_parts_probe", "node", ("tools/test_book_parts_probe.mjs",),
          ("tools/test_book_parts_probe.mjs", "tools/probe_book_parts.mjs", "site/assets/data-release.js",
           "site/assets/app/codex-parts.js", "site/assets/app/data.js", "site/assets/app/access-view.js",
           "site/assets/app/access.js", "site/assets/app/view-results.js", "site/assets/app/category-order.js",
           "site/assets/app/search.js", "site/assets/app/router.js", "site/assets/app/copy.js",
           "site/assets/app/nai-sd.js", "site/assets/app/state.js"),
          r"^PASS book parts probe: stable IDs, v2 validation, fallback and reader parity$", timeout=120,
          read="Synthetic v2 manifests and in-memory books, offline only"),
    Check("data_source", "node", ("tools/test_data_source.mjs",),
          ("tools/test_data_source.mjs", "site/assets/data-source.js", "site/assets/data-release.js", "site/index.html",
           "site/assets/app/codex-parts.js", "site/assets/app/fav-codex.js", "site/assets/app/data.js", "tools/build_codex_heads.mjs",
           "site/assets/first-screen-prewarm.js", "site/assets/book-json-worker.js", "site/assets/app/initial-codex.js", "site/data-source.json"),
          r"^data-source tests passed$"),
    Check("initial_codex", "node", ("tools/test_initial_codex.mjs",),
          ("tools/test_initial_codex.mjs", "site/assets/app/initial-codex.js"),
          r"^initial codex selection: PASS$"),
    Check("site_bundle", "node", ("admin-ui/build-site.mjs", "--check"),
          ("admin-ui/build-site.mjs", "admin-ui/package-lock.json", "tools/site-shell.mjs", "site/index.html", "site/assets/dist.json"),
          r"^site bundle: PASS \([\d.]+-[0-9a-f]{4}\)$",
          read="site/index.html, site/assets/dist.json, site/assets/dist/* and every bundled source module; no network"),
    Check("site_bundle_rules", "node", ("tools/test_site_bundle.mjs",),
          ("tools/test_site_bundle.mjs", "admin-ui/panels.mjs", "admin-ui/panels.json", "tools/site-shell.mjs",
           "tools/site_shell.py", "admin-ui/build-site.mjs", "site/_headers", "site/index.html", "site/assets/dist.json"),
          r"^site bundle rules: PASS \(\d+ files\)$",
          read="Bundled site files copied into a temporary Git repository; no network"),
    Check("module_preload", "node", ("tools/test_module_preload.mjs",),
          ("tools/test_module_preload.mjs", "site/index.html", "site/assets/dist.json"),
          r"^module preload completeness: PASS \(\d+ modules, \d+ preloads\)$",
          read="site/index.html and the static import graph of its module entries; no network"),
    Check("image_queue", "node", ("tools/test_image_queue.mjs",),
          ("tools/test_image_queue.mjs", "site/assets/app/image-queue.js", "site/assets/app/masonry.js"),
          r"^image queue scheduling: PASS$"),
    Check("card_tier", "node", ("tools/test_card_tier.mjs",),
          ("tools/test_card_tier.mjs", "site/assets/app/media.js", "site/assets/app/state.js"),
          r"^card tier: PASS$"),
    Check("card_images", "python", ("-B", "-m", "unittest", "tools.test_card_images"),
          ("tools/test_card_images.py", "site/assets/app/media.js") + MEDIA_SYNC_INPUTS, parser="unittest",
          write="Temporary thumbnails and card images only; no real data or uploads"),
    Check("tag_zh", "node", ("tools/test_tag_zh.mjs",),
          ("tools/test_tag_zh.mjs", "tools/fixtures/tag_zh_keys.json", "site/assets/app/tag-zh-core.js"),
          r"^tag zh core tests passed$"),
    Check("prompt_fragments", "node", ("tools/test_prompt_fragments.mjs",),
          ("tools/test_prompt_fragments.mjs", "site/assets/app/prompt-fragments.js", "site/assets/app/nai-sd.js",
           "site/assets/app/tag-zh-core.js"),
          r"^prompt fragments: selection weights, opaque syntax and draft boundaries passed$"),
    Check("relay_text", "node", ("tools/test_relay_text.mjs",),
          ("tools/test_relay_text.mjs", "site/assets/app/tag-relay-text.js", "site/assets/app/tag-relay-core.js",
           "site/assets/app/tag-relay-v4.js"),
          r"^relay text: passed$"),
    Check("search_data", "node", ("tools/test_search_data.mjs",),
          ("tools/test_search_data.mjs", "site/assets/app/search.js", "site/assets/app/search-state.js",
           "site/assets/app/data.js", "site/assets/app/site-search.js"),
          r"^search/data/site-search: PASS$"),
    Check("settings_storage", "node", ("tools/test_settings_storage.mjs",),
          ("tools/test_settings_storage.mjs", "site/assets/app/ui.js", "site/assets/app/state.js", "site/assets/app/search-state.js",
           "site/assets/app/search.js", "site/assets/app/preferences-storage.js", "site/assets/app/storage-coordinator.js",
           "site/assets/app/ui-motion.js", "site/assets/app/tag-zh.js"),
          r"^settings storage regressions: PASS \([1-9][0-9]* failure cases .*\)$",
          read="UI preference handlers and search scope actions with synthetic storage and DOM"),
    Check("search_directories", "node", ("tools/test_search_directories.mjs",),
          ("tools/test_search_directories.mjs", "site/assets/app/search-directories.js"),
          r"^search directories: PASS$"),
    Check("masonry_viewport", "node", ("tools/test_masonry_viewport.mjs",),
          ("tools/test_masonry_viewport.mjs", "site/assets/app/masonry.js", "site/assets/app/card-images.js"),
          r"^masonry viewport and mobile density regressions: PASS$"),
    Check("entry_links", "node", ("tools/test_entry_links.mjs",),
          ("tools/test_entry_links.mjs", "site/assets/app/entry-links.js", "site/assets/app/link-words.js", "site/assets/app/state.js",
           "site/assets/app/access.js", "site/assets/app/content-blocking.js", "site/assets/app/media.js",
           "site/assets/app/tag-relay-snapshot.js"),
          r"^entry links tests passed$",
          read="Synthetic entries only; no site/data"),
    Check("card_shots", "node", ("tools/test_card_shots.mjs",),
          ("tools/test_card_shots.mjs", "site/assets/app/card-images.js", "site/assets/app/media.js", "site/assets/app/state.js",
           "site/assets/app/search.js", "site/assets/app/entry-links.js"),
          r"^card shots tests passed$",
          read="Synthetic entries only; no site/data"),
    Check("image_overview", "node", ("tools/test_image_overview.mjs",),
          ("tools/test_image_overview.mjs", "site/assets/app/overview-rows.js"),
          r"^image overview tests passed$"),
    Check("page_glow", "node", ("tools/test_page_glow.mjs",),
          ("tools/test_page_glow.mjs", "site/assets/app/page-glow.js", "site/assets/tokens.css"),
          r"^page glow tests passed$"),
    Check("card_depth", "node", ("tools/test_card_depth.mjs",),
          ("tools/test_card_depth.mjs", "site/assets/app/card-depth.js"),
          r"^card depth tests passed$"),
    Check("render_ui", "node", ("tools/test_render_ui.mjs",),
          ("tools/test_render_ui.mjs", "tools/site-shell.mjs", "site/index.html", "site/strings.html", "site/assets/dist.json",
           "site/assets/app/startup.js", "site/assets/app/search-presenter.js",
           "site/assets/app/view-results.js", "site/assets/app/access-view.js", "site/assets/app/codex-ui.js",
           "site/assets/app.js", "site/assets/app/masonry.js", "site/assets/app/ui.js",
           "site/assets/app/report.js", "submissions-ui/src/report/ReportPanel.vue", "submissions-ui/src/report/ReportForm.vue",
           "submissions-ui/src/blocking/BlockingControls.vue",
           "site/assets/app/lightbox.js", "site/assets/app/card-depth.js", "site/assets/tag-relay.css", "tools/build_local_edition.py",
           "submissions-ui/src/relay/Output.vue", "submissions-ui/src/relay/Segment.vue",
           "submissions-ui/src/relay/PlanMenu.vue", "submissions-ui/src/relay/Sources.vue",
           "site/assets/styles.css", "site/assets/fonts/OFL.txt", "site/assets/fonts/atlas-intro-v1.woff2"),
          r"^render UI regressions: PASS$",
          read="Public HTML/CSS/JS source contracts and synthetic DOM fixtures; no site/data or browser"),
    Check("content_blocking", "node", ("tools/test_content_blocking.mjs",),
          ("tools/test_content_blocking.mjs", "site/assets/app/content-blocking.js",
           "site/assets/app/content-blocking-core.js", "site/assets/app/storage-coordinator.js",
           "site/assets/app/artist-style.js", "site/assets/app/favorites-backup-core.js"),
          r"^content blocking: matching, .*whole-artist blocking passed$",
          read="Synthetic entries, artist aliases and in-memory storage transactions"),
    Check("blocking_manager_motion", "node", ("tools/test_blocking_manager_motion.mjs",),
          ("tools/test_blocking_manager_motion.mjs", "site/assets/app/content-blocking-ui.js",
           "site/assets/app/content-blocking.js", "site/assets/app/content-blocking-core.js",
           "site/assets/app/ui-motion.js", "site/assets/community/generated/blocking.js",
           "site/assets/community/generated/vue-runtime.js"),
          r"^blocking manager: keyed nodes, .*reduced motion passed$",
          read="Compiled Vue blocking manager in a synthetic DOM with in-memory storage and animation fixtures"),
    Check("tag_relay_cache", "node", ("--experimental-vm-modules", "tools/test_tag_relay_cache.mjs"),
          ("tools/test_tag_relay_cache.mjs", "site/assets/app/tag-relay-store.js",
           "site/assets/app/tag-relay-v4.js", "site/assets/app/storage-coordinator.js"),
          r"^tag relay cache fence: all tests passed$",
          read="Real module graphs with independent in-memory renderer storage and synthetic Web Locks"),
    Check("tag_relay_access", "node", ("tools/test_tag_relay_access.mjs",),
          ("tools/test_tag_relay_access.mjs", "site/assets/app/tag-relay-compose.js",
           "site/assets/app/tag-relay-editor.js", "site/assets/app/tag-relay-text.js",
           "site/assets/app/tag-relay-v4.js", "site/assets/app/tag-relay-core.js",
           "site/assets/app/tag-relay-store.js", "site/assets/app/tag-relay-snapshot.js", "site/assets/app/copy.js"),
          r"^tag relay access: all tests passed$",
          read="Real module imports, synthetic DOM and in-memory storage/clipboard; copy buttons, history and access guards"),
    Check("tag_relay_compose", "node", ("tools/test_tag_relay_compose.mjs",),
          ("tools/test_tag_relay_compose.mjs", "site/assets/app/tag-relay-compose.js", "site/assets/app/tag-relay-v4.js"),
          r"^tag relay compose: all tests passed$",
          read="Draft, conflict and copy actions with synthetic editor, clock and storage"),
    Check("tag_relay_rollback", "node", ("tools/test_tag_relay_rollback.mjs",),
          ("tools/test_tag_relay_rollback.mjs", "site/assets/app/tag-relay-store.js", "site/assets/app/tag-relay-v4.js",
           "site/assets/app/tag-relay-core.js", "site/assets/app/storage-coordinator.js"),
          r"^tag relay rollback: all tests passed$",
          read="Real store with synthetic storage failures and in-memory compensation"),
    Check("storage_fence", "node", ("--experimental-vm-modules", "tools/test_storage_fence.mjs"),
          ("tools/test_storage_fence.mjs", "site/assets/app/tag-relay-store.js",
           "site/assets/app/tag-relay-v4.js", "site/assets/app/storage-coordinator.js"),
          r"^storage fence regressions: all passed$",
          read="Real module graphs with in-memory storage; no --baseline or --out arguments"),
    Check("codex_matching", "python", ("-B", "-m", "unittest", "tools.test_codex_update_match", "tools.test_suozhang_r18_merge_match"),
          ("tools/test_codex_update_match.py", "tools/test_suozhang_r18_merge_match.py",
           "tools/codex_update_match.py", "tools/suozhang_r18_merge_match.py", "tools/convert.py",
           "tools/migrate_suozhang_char_prompts.py"),
          parser="unittest", write="Synthetic DOCX/JSON and rollback fixtures in temporary directories only"),
    Check("local_tool_transactions", "python", ("-B", "-m", "unittest", "tools.test_local_tool_transactions"),
          ("tools/test_local_tool_transactions.py", "tools/local_file_transaction.py",
           "tools/imgserver.py", "tools/strings_server.py"), parser="unittest",
          read="Listed local editor source and synthetic JSON/image bytes only",
          write="Temporary synthetic originals, thumbnails, JSON, before-images and failure fixtures only"),
    Check("strings_editor_state", "node", ("tools/test_strings_editor_state.mjs",),
          ("tools/test_strings_editor_state.mjs", "tools/strings_editor.html"),
          r"^strings editor state: PASS \([1-9][0-9]* cases\)$",
          read="Actual editor script in synthetic DOM/fetch with controlled request interleavings; no browser"),
    Check("pei_editor_state", "node", ("tools/test_pei_editor_state.mjs",),
          ("tools/test_pei_editor_state.mjs", "tools/pei.html"),
          r"^pei editor state: PASS \([1-9][0-9]* cases\)$",
          read="Actual image editor script with synthetic FileReader, DOM and controlled collection requests"),
    Check("python_tool_safety", "python", ("-B", "-m", "unittest", "tools.test_python_tool_safety"),
          ("tools/test_python_tool_safety.py", "tools/imgserver.py", "tools/strings_server.py",
           "tools/local_file_transaction.py", "tools/retire_r2_assets.py", "tools/takedown_pack_entries.py",
           "tools/convert.py", "tools/codex_update_match.py", "tools/migrate_suozhang_char_prompts.py",
           "tools/fixtures/r2_acceptance_registry.json") + MEDIA_SYNC_INPUTS, parser="unittest", timeout=120,
          read="Project sources and the checked-in synthetic media registry only",
          write="Synthetic temporary media, JSON, backups and mocked maintenance inputs only",
          network="Temporary loopback editor fixtures only; remote operations mocked"),
    Check("runner", "python", ("-B", "-m", "unittest", "tools.test_run_project_checks"),
          ("tools/run_project_checks.py", "tools/test_run_project_checks.py"), parser="unittest",
          write="Temporary synthetic scripts, logs and output trees only; runner reports", timeout=120),
    Check("data_proxy", "node", ("tools/test_data_proxy.mjs",),
          ("tools/test_data_proxy.mjs", "functions/data/[[path]].js") + R2_READER_INPUTS, r"^data proxy tests passed$"),
    Check("r2_proxy", "node", ("tools/test_r2_proxy.mjs",),
          ("tools/test_r2_proxy.mjs", "functions/r2/[[key]].js", "functions/_account-submissions.js",
           "functions/_community-hub.js", "functions/_community-moderation.js", "functions/api/moderate/community/[[path]].js")
          + ACCOUNT_INPUTS + MODERATION_INPUTS, r"^r2 proxy tests passed$",
          sqlite=True, read="Real media access handlers, synthetic images and accounts; SQLite :memory: only"),
    Check("share_backend", "node", ("tools/test_share_backend.mjs",),
          ("tools/test_share_backend.mjs", "functions/_share.js", "functions/_community-hub.js", "wrangler.jsonc") + R2_READER_INPUTS, r"^share backend tests passed$"),
    Check("performance_comparison", "python", ("-B", "-m", "unittest", "tools.test_verify_performance"),
          ("tools/test_verify_performance.py", "tools/verify_performance.py", "tools/verify_ui.py", "tools/build_tag_zh.py",
           "tools/performance_probe.js", "tools/verify_weak_network.py", "tools/weak_network_probe.js",
           "tools/weak_network_server.mjs", "tools/r2_data_protocol.py", "tools/run_project_checks.py",
           "tools/performance_budget.py", "tools/test_performance_budget.mjs"),
          parser="unittest", read="Synthetic timing and Node budget fixtures only; no Chrome or private data",
          write="Temporary synthetic site assets and reports; runner reports"),
    Check("performance_budget", "node", ("tools/test_performance_budget.mjs",),
          ("tools/test_performance_budget.mjs", "tools/performance_budget.py", "site/index.html", "site/assets/dist.json"),
          r"^PASS initial page performance budget$",
          read="Local homepage and its bundled scripts and styles; normalized bytes and per-file gzip"),
    Check("site_performance", "node", ("tools/test_site_performance.mjs",),
          ("tools/test_site_performance.mjs", "tools/sqlite-d1-test-harness.mjs", "migrations/0005_site_metrics.sql",
           "site/assets/performance-contract.js", "site/assets/site-metrics-contract.js", "site/assets/app/site-performance.js",
           "site/assets/app/site-analytics.js", "functions/_site_metrics.js", "functions/_site_metrics_read.js",
           "functions/_site_build.cjs", "site/assets/dist.json",
           "functions/api/site-metrics.js", "functions/api/site-metrics/report.js"),
          r"^PASS performance telemetry: private buckets, foreground timings, cancellation, quotas, independent switches and isolated SQLite reports$",
          sqlite=True, read="Fake browser clock and events, synthetic read token, SQLite :memory: only"),
    Check("site_analytics", "node", ("tools/test_site_analytics.mjs",),
          ("tools/test_site_analytics.mjs", "site/assets/site-metrics-contract.js", "site/assets/app/site-analytics.js"),
          r"^PASS anonymous metrics client: privacy, zero-send defaults, queue, throttle, timeout, no replay$"),
    Check("site_metrics_hooks", "node", ("tools/test_site_metrics_hooks.mjs",),
          ("tools/test_site_metrics_hooks.mjs", *ATLAS_RESULT_INPUTS,
           "site/assets/app/tag-relay-compose.js",
           "site/assets/app.js", "site/assets/app/site-analytics.js",
           "site/assets/app/favorites-backup-controller.js"),
          r"^PASS anonymous metrics hooks: real copy/share/export/filter action bodies, success ordering, cancellation, manual/blocked/failure exclusion$"),
    Check("card_metrics", "node", ("tools/test_card_metrics.mjs",),
          ("tools/test_card_metrics.mjs", "tools/sqlite-d1-test-harness.mjs", "tools/site-metrics-maintenance/worker.js",
           "functions/api/card-metrics.js", "functions/_card_metrics.js", "functions/_card_catalog.js", "functions/_card_time.js",
           "site/assets/app/card-queue.js", "site/assets/card-metrics-contract.js", "migrations-cards/0001_card_activity.sql",
           "functions/api/site-metrics.js", "functions/api/site-metrics/report.js", "migrations/0005_site_metrics.sql",
           "wrangler.jsonc", "tools/site-metrics-maintenance/wrangler.jsonc", "site/assets/dist.json"),
          r"^PASS card activity: public catalog, delivery, privacy, Beijing days, counts, limits, reports and cleanup$",
          sqlite=True, read="Mocked release and anonymous events, SQLite :memory: only"),
    Check("site_metrics_backend", "node", ("tools/test_site_metrics_backend.mjs",),
          ("tools/test_site_metrics_backend.mjs", "tools/sqlite-d1-test-harness.mjs",
           "functions/_site_metrics.js", "functions/api/site-metrics.js", "functions/api/admin/site-metrics.js",
           "functions/_site_build.cjs", "site/assets/dist.json",
           "migrations/0001_community_likes.sql", "migrations/0002_engagement_tombstones.sql",
           "migrations/0003_favorites_pickup.sql", "migrations/0004_submission_guards.sql", "migrations/0005_site_metrics.sql"),
          r"^PASS anonymous metrics backend: real SQLite migration, strict schema, disabled fallback, privacy, atomic throttle, retention, authenticated aggregates$",
          sqlite=True, read="Listed source and migration SQL; SQLite :memory: only"),
    Check("site_search_observation", "node", ("tools/test_site_search_observation.mjs",),
          ("tools/test_site_search_observation.mjs", *ATLAS_RESULT_INPUTS, "site/assets/app/virtual-views.js",
           "site/assets/app/path-code.js",
           "site/assets/app/search-controller.js", "site/assets/app/search-presenter.js",
           "site/assets/app/view-navigation.js", "site/assets/app/book-navigation.js",
           "site/assets/app.js", "site/assets/app/ui.js",
           "site/assets/app/site-analytics.js", "site/assets/app/search-zh.js", "site/assets/app/search.js"),
          r"^PASS search observation cancellation: 800 ms clear/history, raw search/results, invalid callbacks, navigation, scopes, latest-only completion$",
          read="app.js / ui.js search function bodies replayed with in-memory dependencies; fake analytics host, no network or storage"),
    Check("site_metrics_production", "node", ("tools/test_site_metrics_production.mjs",),
          ("tools/test_site_metrics_production.mjs", "tools/sqlite-d1-test-harness.mjs",
           "functions/_site_metrics.js", "functions/_site_metrics_read.js", "functions/api/site-metrics/report.js",
           "functions/api/admin/site-metrics.js", "functions/api/site-metrics.js", "functions/_site_build.cjs", "site/assets/dist.json",
           "tools/site-metrics-maintenance/worker.js", "migrations/0005_site_metrics.sql"),
          r"^PASS metrics read-only authorization, expiry, no administrator privileges, report schema, retention boundaries and unrelated-table preservation$",
          sqlite=True, read="Synthetic token, frozen clock and SQLite :memory: only; no production access"),
    Check("accounts_backend", "node", ("tools/test_accounts_backend.mjs",),
          ("tools/test_accounts_backend.mjs",) + ACCOUNT_INPUTS,
          r"^PASS accounts backend: email code login, hashed storage, cookie attributes, single-use and attempt limits, rate limits and daily cap, allowlist, sessions, email change, account deletion, sequential uid, uid range$",
          sqlite=True, read="Listed source and migrations-users SQL; frozen clock, fake mailer, in-memory R2 and SQLite :memory: only"),
    Check("account_profile_backend", "node", ("tools/test_account_profile_backend.mjs",),
          ("tools/test_account_profile_backend.mjs", "functions/api/account/profile.js", "functions/api/account/avatar.js",
           "functions/_account-submissions.js", "site/assets/app/account-client.js") + ACCOUNT_INPUTS,
          r"^PASS account profiles: binary upload, cross-device migration, access control, concurrent updates, reset and account deletion$",
          sqlite=True, read="Account handlers with SQLite, in-memory R2 and two simulated devices"),
    Check("account_submissions", "node", ("tools/test_account_submissions.mjs",),
          ("tools/test_account_submissions.mjs", "functions/_account-submissions.js", "functions/_community-owner.js",
           "functions/_community-hub.js", "functions/api/account/submissions.js", "functions/api/account/submissions/claim.js",
           "functions/api/community-owner.js") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^PASS account submissions: automatic links, explicit claims, scoped management, pagination, withdrawing and anonymizing on deletion$",
          sqlite=True, read="Real account and community handlers, synthetic submissions, in-memory D1 and R2"),
    Check("favorites_sync_backend", "node", ("tools/test_favorites_sync_backend.mjs",),
          ("tools/test_favorites_sync_backend.mjs",) + ACCOUNT_INPUTS,
          r"^PASS favorites sync backend: op validation, idempotent replay, note merge, folder rename, delete-wins cascade, item limit, paging, optimistic lock, resync, daily cloud history, tombstone purge, account isolation, read-cost guards$",
          sqlite=True, read="Listed source and migrations-users SQL; frozen clock, in-memory R2 and SQLite :memory: only"),
    Check("favorites_sync_client", "node", ("tools/test_favorites_sync_client.mjs",),
          ("tools/test_favorites_sync_client.mjs", "tools/favorites-library-test-loader.mjs",
           "site/assets/app/favorites-sync.js", "site/assets/app/account-client.js", "site/assets/app/view-work.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js",
           "site/assets/app/favorites-backup-core.js", "site/assets/app/favorites-backup-store.js", "site/assets/app/storage-coordinator.js") + ACCOUNT_INPUTS,
          r"^PASS favorites sync client: input parity, first merge, offline add/remove union, delete wins, note merge, folder rename and same-name merge, interrupted upload, account switch, cloud replace, unlink guard, auto trigger, signed-out stop, cloud history, bulk batches$",
          sqlite=True, timeout=180,
          read="Real browser modules and Pages handlers wired through an in-process fetch; in-memory storage, R2 and SQLite only"),
    Check("favorites_capacity", "node", ("tools/test_favorites_capacity.mjs",),
          ("tools/test_favorites_capacity.mjs", "tools/favorites-library-test-loader.mjs",
           "site/assets/app/favorites-sync.js", "site/assets/app/account-client.js", "site/assets/app/view-work.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js",
           "site/assets/app/favorites-backup-core.js", "site/assets/app/favorites-backup-store.js",
           "site/assets/app/storage-coordinator.js", "site/assets/app/favorites-transfer.js",
           "site/assets/app/account-ui-state.js") + ACCOUNT_INPUTS,
          r"^PASS favorites capacity: JSON round trips, rate limits, resumable sync and cancellation$",
          sqlite=True, timeout=180,
          read="Synthetic large libraries, fake clock, two in-memory clients and SQLite D1/R2 fixtures"),
    Check("favorites_link_capacity", "node", ("--test", "--test-reporter=tap", "tools/test_favorites_link_capacity.mjs"),
          ("tools/test_favorites_link_capacity.mjs", "tools/favorites-library-test-loader.mjs",
           "site/assets/app/favorites-sync.js", "site/assets/app/account-client.js", "site/assets/app/view-work.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js",
           "site/assets/app/favorites-backup-core.js", "site/assets/app/favorites-backup-store.js",
           "site/assets/app/storage-coordinator.js", "site/assets/app/account-ui-state.js") + ACCOUNT_INPUTS,
          parser="node_test", sqlite=True, timeout=180, read="Local libraries and in-memory account link simulations"),
    Check("account_ui_state", "node", ("tools/test_account_ui_state.mjs",),
          ("tools/test_account_ui_state.mjs", "site/assets/app/account-ui-state.js", "site/assets/app/account-client.js",
           "site/assets/app/account-profile.js", "site/assets/app/account-slots.js"),
          r"^PASS account UI: sync states, profile avatar/name, submission login, account-bound pagination and claims, multi-batch withdrawal or anonymizing$",
          read="Account state and submission client with synthetic responses"),
    Check("bound_2026_backend", "node", ("tools/test_bound_2026_backend.mjs",),
          ("tools/test_bound_2026_backend.mjs", "functions/api/account/bound-2026.js") + ACCOUNT_INPUTS,
          r"^PASS bound 2026 backend: own card only, no card, signed out, account deletion, missing table$",
          sqlite=True, read="Real login and card handlers with migrations-users SQL; SQLite :memory: only"),
    Check("bound_2026_entry", "node", ("tools/test_bound_2026_entry.mjs",),
          ("tools/test_bound_2026_entry.mjs", "site/assets/app/bound-2026.js", "site/assets/app/account-client.js",
           "site/assets/app/modal.js", "site/assets/app/lazy-styles.js", "site/assets/app/vue-panel.js"),
          r"^bound 2026 entry: PASS$", read="Entry timing with synthetic accounts and in-memory storage"),
    Check("bound_2026_roster", "python", ("-B", "-m", "unittest", "tools.test_freeze_bound_2026"),
          ("tools/test_freeze_bound_2026.py", "tools/freeze_bound_2026.py") + ACCOUNT_INPUTS, parser="unittest",
          read="Roster SQL against migrations-users in SQLite :memory:; no Wrangler call",
          write="One generated summary in a temporary directory"),
    Check("favorites_backup_ui", "node", ("tools/test_favorites_backup_ui.mjs",),
          ("tools/test_favorites_backup_ui.mjs", "tools/favorites-library-test-loader.mjs", "tools/sqlite-d1-test-harness.mjs",
           "site/index.html", "site/assets/app/favorites-backup.js", "site/assets/app/favorites-backup-controller.js",
           "site/assets/app/favorites-backup-store.js", "site/assets/app/favorites-library-store.js",
           "site/assets/app/favorites-backup-core.js", "site/assets/app/favorites-library-core.js",
           "site/assets/app/favorites-preview-worker.js", "site/assets/app/favorites-transfer.js",
           "site/assets/app/favorites-pickup.js", "site/assets/community/generated/backup.js",
           "site/assets/community/generated/vue-runtime.js", "functions/_pickup.js",
           "functions/api/favorites-pickup/index.js", "functions/api/favorites-pickup/redeem.js",
           "migrations/0001_community_likes.sql", "migrations/0002_engagement_tombstones.sql", "migrations/0003_favorites_pickup.sql"),
          r"^favorites backup UI: all tests passed$", sqlite=True,
          read="Production backup UI and pickup handlers with synthetic DOM, in-memory storage, clipboard and SQLite"),
    Check("favorites_replace_confirmation", "node", ("tools/test_favorites_replace_confirmation.mjs",),
          ("tools/test_favorites_replace_confirmation.mjs", "tools/favorites-library-test-loader.mjs",
           "site/assets/app/favorites-backup-store.js", "site/assets/app/favorites-library-store.js", "site/assets/app/view-work.js"),
          r"^favorites replace confirmation: all tests passed$",
          read="Synthetic favorites backup and lock interleavings; in-memory browser storage only"),
    Check("community_rebuild", "node", ("tools/test_community_rebuild.mjs",),
          ("tools/test_community_rebuild.mjs", "tools/memory-r2-test-harness.mjs", "functions/_lib.js",
           "migrations/0009_submissions_feedback.sql",
           "functions/_community-owner.js", "functions/_community-withdrawal.js", "functions/api/community-owner.js",
           "tools/store-test-env.mjs", "tools/sqlite-d1-test-harness.mjs", "functions/_store.js",
           "functions/api/community.js", "functions/api/admin/community/[[path]].js", "functions/_record-store.js", "functions/_record-index.js"),
          r"^community aggregate concurrency: PASS \([1-9][0-9]* cases\)$",
          sqlite=True, read="Synthetic in-memory R2, SQLite and cache, controlled interleavings and content-hash ETags"),
    Check("moderation_concurrency", "node", ("tools/test_moderation_concurrency.mjs",),
          ("tools/test_moderation_concurrency.mjs",) + MODERATION_INPUTS,
          r"^moderation concurrency tests: PASS$",
          read="Real handlers with synthetic R2 and controlled stale requests, conditional writes and failures"),
    Check("record_store_edges", "node", ("tools/test_record_store_edges.mjs",),
          ("tools/test_record_store_edges.mjs",) + MODERATION_INPUTS,
          r"^record store edges: PASS \([1-9][0-9]* cases\)$",
          read="Synthetic paginated R2 metadata, 50001 retained records, malformed legacy JSON and controlled index failures"),
    Check("admin_community", "node", ("tools/test_admin_community_backend.mjs",),
          ("tools/test_admin_community_backend.mjs",) + MODERATION_INPUTS,
          r"^admin community memory flow: PASS$"),
    Check("admin_feedback", "node", ("tools/test_admin_feedback_backend.mjs",),
          ("tools/test_admin_feedback_backend.mjs", "site/assets/admin/editor.js") + MODERATION_INPUTS,
          r"^admin feedback memory flow: PASS$"),
    Check("admin_ui_bundle", "node", ("admin-ui/build.mjs", "--check"),
          ("admin-ui/build.mjs", "admin-ui/package.json", "admin-ui/package-lock.json",
           "admin-ui/src/entry.js", "admin-ui/src/App.vue", "admin-ui/src/routes.js",
           "admin-ui/src/pages/Overview.vue", "admin-ui/src/pages/Review.vue", "admin-ui/src/pages/AiResults.vue",
           "admin-ui/src/feedback/FeedbackInbox.vue", "admin-ui/src/pages/Accounts.vue", "admin-ui/src/pages/Plaza.vue",
           "admin-ui/src/pages/Settings.vue",
           "site/admin.html", "site/assets/admin2/main.js", "site/assets/admin2/admin.css", "site/assets/admin2/generated/admin.js",
           "site/assets/community/constants.js", "site/assets/community/png-metadata.js", "site/assets/community/params-core.js",
           "site/assets/app/feedback-progress.js", "site/assets/data-source.js"),
          r"^admin UI bundle: PASS$", source_trees=("admin-ui/src",),
          read="Check the Vue source and bundle hashes only; no npm install or build"),
    Check("community_low_risk", "node", ("tools/test_community_backend_low_risk.mjs",),
          ("tools/test_community_backend_low_risk.mjs",) + MODERATION_INPUTS,
          r"^community/backend low-risk regressions: PASS$"),
    Check("community_submit", "node", ("tools/test_community_submit_backend.mjs",),
          ("tools/test_community_submit_backend.mjs", "site/assets/community/params-core.js") + MODERATION_INPUTS,
          r"^community submit backend: PASS$"),
    Check("community_likes", "node", ("tools/test_community_likes_backend.mjs",),
          ("tools/test_community_likes_backend.mjs",) + MODERATION_INPUTS,
          r"^community likes backend: PASS$", sqlite=True,
          read="Synthetic R2 and SQLite :memory: with existing migration SQL; no production bindings"),
    Check("submission_guards", "node", ("tools/test_submission_guards.mjs",),
          ("tools/test_submission_guards.mjs",) + MODERATION_INPUTS,
          r"^submission guards: PASS$", sqlite=True,
          read="Synthetic R2, notification fetch stub and SQLite :memory:; no credentials or external requests"),
    Check("submission_upload", "node", ("tools/test_submission_upload.mjs",),
          ("tools/test_submission_upload.mjs", "site/assets/community/compose-send.js") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^submission upload, daily quota and reminder: PASS$", sqlite=True,
          read="Real handlers with synthetic images, in-memory R2 and SQLite :memory:; no credentials or external requests"),
    Check("community_submit_recovery", "node", ("tools/test_community_submit_recovery.mjs",),
          ("tools/test_community_submit_recovery.mjs", "tools/memory-r2-test-harness.mjs",
           "tools/sqlite-d1-test-harness.mjs", "functions/api/submit.js", "functions/_lib.js",
           "functions/_params_core.js", "functions/model-taxonomy.js", "site/assets/community/model-taxonomy.js", "functions/_params_stream.js", "functions/_submission_guards.js", "functions/_submission_uploads.js", "functions/_record-store.js", "functions/_record-index.js", "migrations/0004_submission_guards.sql"),
          r"^community submission recovery: PASS \([1-9][0-9]* cases\)$",
          sqlite=True, read="Listed source and migration SQL; synthetic R2 fault injection and SQLite :memory: only"),
    Check("frontend_loading_recovery", "node", ("--experimental-vm-modules", "tools/test_frontend_loading_recovery.mjs"),
          ("tools/test_frontend_loading_recovery.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/search-controller.js",
           "site/assets/app/view-work.js", "site/assets/app/search-state.js", "site/assets/app/search-zh.js",
           "site/assets/app/tag-zh.js",
           "site/assets/app/tag-relay-compose.js",
           "site/assets/app/data.js", "site/assets/app/site-search.js", "site/assets/data-source.js",
           "site/assets/app/state.js", "site/assets/app/access.js", "site/assets/app/path-code.js",
           "site/assets/app/nai-default-tags.js", "site/assets/app/search.js", "site/assets/data-release.js"),
          r"^frontend loading recovery: [1-9][0-9]*/[1-9][0-9]* PASS; 0 FAIL$"),
    Check("feedback_list_budget", "node", ("tools/test_feedback_list_budget.mjs",),
          ("tools/test_feedback_list_budget.mjs", "tools/memory-r2-test-harness.mjs",
           "functions/api/admin/feedback.js", "functions/_feedback-list.js", "functions/_feedback.js", "functions/_lib.js", "functions/_record-store.js", "functions/_record-index.js"),
          r"^feedback list budget: PASS \([1-9][0-9]* cases\)$"),
    Check("feedback_list_client", "node", ("tools/test_feedback_list_client.mjs",),
          ("tools/test_feedback_list_client.mjs", "site/assets/admin/api.js", "site/assets/admin/state.js",
           "site/assets/app/feedback-progress.js"), r"^feedback list client: PASS \([1-9][0-9]* cases\)$"),
    Check("ui_result_states", "python", ("-B", "-m", "unittest", "tools.test_verify_ui"),
          ("tools/test_verify_ui.py", "tools/verify_ui.py", "tools/verify_history_resume.py", "tools/history_resume_scenarios.py",
           "tools/test_favorites_origin_migration_browser.py",
           "tools/verify_frontend_loading_recovery.py", "tools/verify_community_codex.py", "tools/build_tag_zh.py",
           "tools/site_shell.py"), parser="unittest",
          write="Synthetic CDP messages, temporary asset fixtures and result reports; no browser or network"),
    Check("publish_safety", "python", ("-B", "-m", "unittest", "tools.test_publish_safety", "tools.test_publish_data_r2",
                                     "tools.test_sync_r2", "tools.test_publish_takedowns"),
          ("tools/test_publish_safety.py", "tools/test_publish_data_r2.py", "tools/test_sync_r2.py", "tools/test_publish_takedowns.py",
           "tools/preview_server.py", "tools/preview_accounts.py", "tools/site_shell.py") + R2_RELEASE_INPUTS, parser="unittest", timeout=120,
          network="Synthetic loopback socket fixtures only; no external service requests",
          write="Synthetic temporary data/configuration and FakeR2 only; no real data, credentials or publishing"),
    Check("r2_cas_local", "python", ("-B", "-m", "unittest", "tools.test_r2_cas_experiment", "tools.test_r2_cas_store"),
          ("tools/test_r2_cas_experiment.py", "tools/test_r2_cas_store.py", "tools/r2_cas_experiment/lab.py",
           "tools/r2_cas_experiment/__main__.py",
           "tools/fixtures/r2_acceptance_registry.json", "tools/r2_cas_experiment/reader.mjs") + R2_RELEASE_INPUTS,
          parser="unittest", timeout=120,
          read="Listed source and synthetic JSON only; production configuration is not loaded",
          write="Isolated output fixtures and SQLite stores only; no business data or remote writes",
          network="None; local lab entrypoint blocks sockets and production client construction"),
    Check("r2_cas_reader", "node", ("--test", "--test-reporter=tap", "tools/test_r2_cas_reader.mjs"),
          ("tools/test_r2_cas_reader.mjs", "tools/r2_cas_experiment/reader.mjs", "tools/fixtures/r2_cas_v2.json",
           "tools/r2_cas_experiment/protocol.py"), parser="node_test", timeout=90,
          read="Synthetic protocol bytes and listed source; Python subprocess checks cross-language identity",
          write="No business files; subprocess bytecode disabled", network="None; callbacks and synthetic bytes only"),
    Check("artist_styles", "python", ("-B", "-m", "unittest", "tools.test_build_artist_styles"),
          ("tools/test_build_artist_styles.py", "tools/build_artist_styles.py", "tools/artist_style_labels.py",
           "tools/nai_default_tags.py", "tools/fixtures/artist_specimen_order.json"), parser="unittest",
          write="Synthetic local books, style roots and immutable neighbor shards in temporary directories only"),
    Check("codex_head", "node", ("tools/test_codex_head.mjs",),
          ("tools/test_codex_head.mjs", "site/assets/app/codex-head.js", "site/assets/app/initial-codex.js",
           "site/assets/app/artist-style.js", "site/assets/app/data.js"), r"^codex head: PASS$",
          read="Synthetic codex entries only; no real data files or network"),
    Check("artist_style", "node", ("tools/test_artist_style.mjs",),
          ("tools/test_artist_style.mjs", *ATLAS_RESULT_INPUTS, "site/assets/app/artist-style.js",
           "site/assets/app/codex-ui.js", "site/assets/app/featured.js", "tools/fixtures/artist_specimen_order.json",
           "site/assets/app/codex-route-compat.js", "site/assets/app/path-code.js", "site/assets/data-source.js"),
          r"^artist style: PASS$", read="Synthetic artist records and controlled fetch; no private data"),
    Check("artist_style_counts", "node", ("tools/test_artist_style_counts.mjs",),
          ("tools/test_artist_style_counts.mjs", "site/assets/app/artist-style.js", "site/assets/app/codex-ui.js",
           "site/assets/app/masonry.js", "site/assets/app/featured.js", "site/assets/app/access.js",
           "site/assets/app/state.js", "site/assets/app/data.js", "site/assets/app/search.js",
           "site/assets/app/media.js", "site/assets/app/copy.js", "site/assets/app/favorites.js",
           "site/assets/app/category-order.js", "site/assets/data-source.js", "site/assets/data-release.js"),
          r"^artist style counts and canonical titles: PASS$",
          read="Actual style/access/card modules with synthetic books, controlled fetch, DOM and random-history fixtures"),
    Check("artist_style_loading", "node", ("tools/test_artist_style_loading.mjs",),
          ("tools/test_artist_style_loading.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/view-state.js",
           "site/assets/app/artist-style.js", "site/assets/data-source.js"),
          r"^artist style loading: PASS \([1-9][0-9]* cases\)$",
          read="Real release loader with synthetic data, aborted requests and retries only"),
    Check("related_directory_route", "node", ("tools/test_related_directory_route.mjs",),
          ("tools/test_related_directory_route.mjs", "site/assets/app/browse-actions.js", "site/assets/app/browse-state.js",
           "site/assets/app/view-state.js", "site/assets/app/search-state.js",
           "site/assets/app/search.js",
           "site/assets/app/codex-route-compat.js"), r"^related directory route: PASS \([1-9][0-9]* cases\)$",
          read="Actual directory action with synthetic books, routes and search matching"),
    Check("codex_view_restore", "node", ("tools/test_codex_view_restore.mjs",),
          ("tools/test_codex_view_restore.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/view-render.js",
           "site/assets/app/view-navigation.js", "site/assets/app/view-state.js", "site/assets/app/view-refresh.js"),
          r"^codex view delayed detail: PASS \([1-9][0-9]* cases\)$",
          read="Actual view entrypoint with controlled timers and synthetic navigation"),
    Check("r2_publisher", "python", ("-B", "-m", "unittest", "tools.test_publish_data_r2_v2", "tools.test_build_updates_index"),
          ("tools/test_publish_data_r2_v2.py", "tools/test_publish_data_r2.py", "tools/test_build_updates_index.py",
           "tools/build_updates_index.py") + R2_RELEASE_INPUTS, parser="unittest", timeout=120,
          write="Synthetic temporary snapshots and local SQLite below output only; no business data or remote writes",
          network="None; local CLI cases block sockets and production configuration loading"),
    Check("r2_pool", "python", ("-B", "-m", "unittest", "tools.test_r2_connection_pool"),
          ("tools/test_r2_connection_pool.py",) + MEDIA_SYNC_INPUTS, parser="unittest", timeout=90,
          network="Loopback HTTP/CONNECT fixtures only; test factory redirects fake HTTPS endpoints to localhost",
          write="Temporary synthetic bytes and loopback server only; no business files or remote uploads"),
    Check("r2_protocol", "node", ("--test", "--test-reporter=tap", "tools/test_data_release.mjs"),
          ("tools/test_data_release.mjs", "site/assets/data-release.js", "tools/r2_data_protocol.py",
           "tools/fixtures/r2_cas_v2.json"), parser="node_test", timeout=90),
    Check("r2_compat", "node", ("tools/test_r2_data_compat.mjs",),
          ("tools/test_r2_data_compat.mjs", "workers/r2-data-compat/worker.js",
           "workers/r2-data-compat/config.example.jsonc") + R2_READER_INPUTS,
          r"^R2 data compatibility tests passed$", read="Synthetic bytes and in-memory bindings; no platform configuration or network"),
    Check("r2_verifier_safety", "python", ("-B", "-m", "unittest", "tools.test_verify_r2_cas_integration", "tools.test_verify_r2_reading_browser"),
          ("tools/test_verify_r2_cas_integration.py", "tools/test_verify_r2_reading_browser.py",
           "tools/verify_r2_cas_integration.py", "tools/verify_r2_reading_browser.py", "tools/fixtures/r2_acceptance_registry.json",
           "tools/verify_frontend_loading_recovery.py", "tools/verify_ui.py", "tools/build_tag_zh.py",
           "tools/site_shell.py") + R2_RELEASE_INPUTS,
          parser="unittest", timeout=90, write="Synthetic sentinel/output guard fixtures only; no real browser or business files"),
    Check("r2_platform_cli_safety", "python", ("-B", "-m", "unittest", "tools.test_verify_r2_platform_s3", "tools.test_verify_r2_platform_http"),
          ("tools/test_verify_r2_platform_s3.py", "tools/test_verify_r2_platform_http.py",
           "tools/verify_r2_platform_s3.py", "tools/verify_r2_platform_http.py", "tools/fixtures/r2_acceptance_registry.json",
           "workers/r2-platform-test/worker.js", "workers/r2-data-compat/worker.js") + R2_RELEASE_INPUTS,
          parser="unittest", timeout=90, write="Synthetic resource manifests and temporary output guards only; no platform requests",
          network="None; mocks exercise default-plan and target/credential isolation, never --run against a real service"),
    Check("r2_platform_worker", "node", ("tools/test_r2_platform_worker.mjs",),
          ("tools/test_r2_platform_worker.mjs", "workers/r2-platform-test/worker.js",
           "workers/r2-data-compat/worker.js") + R2_READER_INPUTS,
          r"^R2 platform test Worker guards and synthetic cases passed$",
          write="In-memory synthetic binding only; no deployment or real R2",
          network="None; global fetch is replaced by a fail-closed stub"),
    Check("search_benchmark_public", "node", ("tools/test_benchmark_search_v1.mjs",),
          ("tools/test_benchmark_search_v1.mjs", "tools/benchmark_search_v1.mjs", "tools/fixtures/search_benchmark.json",
           "site/assets/app/search.js", "site/assets/app/search-directories.js", "site/assets/app/state.js",
           "site/assets/app/access.js", "site/assets/app/path-code.js"),
          r"^search benchmark harness: PASS \(public semantics, changed input, distributions, snapshots and comparison guard\)$",
          write="Temporary public synthetic JSON only; no private data or performance improvement claim"),
    # Windows 的每次 BAT 调用仍由测试独立限时 15 秒。两组各有多次真实 cmd 启动，
    # 整组分别按 22 次、14 次调用预留时间，另含 30 秒准备与清理。
    Check("publish_entrypoints", "python", ("-B", "-m", "unittest", "tools.test_publish_entrypoints", "tools.test_publish_program"),
          ("tools/test_publish_entrypoints.py", "tools/test_publish_program.py", "tools/publish_program.py", "单项工具/回滚数据.bat",
           "单项工具/发布.bat", "单项工具/发布数据.bat", "单项工具/后台反馈预览.bat", "单项工具/共创联调预览.bat"),
          parser="unittest", platform="nt", write="Temporary copies and fake executables only; no real publishing", timeout=360),
    Check("local_data", "python", ("-B", "-m", "unittest", "tools.test_lint_data", "tools.test_data_backup",
                                   "tools.test_build_share_index", "tools.test_build_artist_index", "tools.test_build_tag_zh",
                                   "tools.test_translate_tag_zh"),
          ("tools/test_lint_data.py", "tools/lint_data.py", "tools/test_data_backup.py", "tools/data_backup.py",
           "tools/test_publish_data_r2.py", "tools/build_updates_index.py", "tools/build_codex_heads.mjs",
           "tools/build_share_index.py", "tools/build_artist_index.py", "tools/build_tag_zh.py",
           "tools/test_build_share_index.py", "tools/test_build_artist_index.py", "tools/test_build_tag_zh.py",
           "tools/tag_translation_rules.py", "tools/translate_tag_zh.py", "tools/test_translate_tag_zh.py",
           "tools/fixtures/artist_keys.json", "tools/fixtures/tag_zh_keys.json") + R2_RELEASE_INPUTS,
          parser="unittest", timeout=180, read="Synthetic books, media and registry, offline Node heads check",
          write="Temporary fixtures, isolated snapshots and restores only"),
    Check("audit_entrypoints", "python", ("-B", "-m", "unittest", "tools.test_project_audit_entrypoints"),
          ("tools/test_project_audit_entrypoints.py", "单项工具/工程自检.bat", "单项工具/手机性能回归.bat", "法典图鉴.bat",
           "单项工具/数据体检.bat", "单项工具/数据灾备.bat"),
          parser="unittest", platform="nt", write="Temporary copies and fake executables only", timeout=240),
    Check("nai_default_tags", "node", ("tools/test_nai_default_tags.mjs",),
          ("tools/test_nai_default_tags.mjs", "tools/fixtures/nai_default_tags.json",
           "site/assets/app/nai-default-tags.js", "site/assets/app/data.js", "site/assets/app/state.js",
           "site/assets/data-source.js", "site/assets/app/path-code.js"),
          r"^NAI default tags: [1-9][0-9]* shared boundary cases and loading integration passed$"),
    Check("nai_default_tags_community", "node", ("tools/test_nai_default_tags_community.mjs",),
          ("tools/test_nai_default_tags_community.mjs", "site/assets/app/community-codex.js",
           "site/assets/app/data.js", "site/assets/app/state.js", "site/assets/app/nai-default-tags.js", "site/assets/data-source.js"),
          r"^NAI default tags community: PASS \(adapter and live loading integration\)$"),
    Check("community_codex", "node", ("tools/test_community_codex.mjs",),
          ("tools/test_community_codex.mjs", "site/assets/app/community-codex.js", "site/assets/app/account-profile.js", "site/assets/app/community-refresh.js",
           "site/assets/community/hub-facets.js",
           "site/assets/app/community-hub.js", "site/assets/app/router.js", "site/assets/app/data.js", "site/assets/app/lightbox.js", "site/assets/community/constants.js"),
          r"^community codex adapter, grading, cache, search, virtual views and same-image routes passed$"),
    Check("community_return_matching", "node", ("tools/test_community_return_matching.mjs",),
          ("tools/test_community_return_matching.mjs", "site/assets/community/return-match.js",
           "site/assets/community/return-relations.js", "site/assets/community/return-notices.js",
           "site/assets/community/return-visibility.js", "site/assets/site-metrics-contract.js"),
          r"^community return matching: PASS$"),
    Check("community_return_samples", "node", ("tools/test_community_return_samples.mjs",),
          ("tools/test_community_return_samples.mjs", "tools/fixtures/community_return_samples.json",
           "site/assets/community/return-match.js", "site/assets/community/return-relations.js",
           "site/assets/app/nai-default-tags.js"),
          r"^community return samples: PASS$"),
    Check("community_return_composer", "node", ("tools/test_community_return_composer.mjs",),
          ("tools/test_community_return_composer.mjs", "submissions-ui/src/return-choice.js", "submissions-ui/src/model.js",
           "submissions-ui/src/edit.js", "submissions-ui/src/composer/draft.js",
           "site/assets/community/compose-send.js", "site/assets/community/upload-client.js"),
          r"^community return composer: PASS$"),
    Check("community_return_sources", "node", ("tools/test_community_return_sources.mjs",),
          ("tools/test_community_return_sources.mjs", "functions/_community-return-sources.js",
           "migrations/0011_community_merge.sql", "migrations/0012_community_work_stats.sql",
           "functions/_admin-return-sources.js", "functions/api/admin/v2/[[path]].js",
           "functions/_community-merge.js", "functions/_community-owner.js", "functions/_account-submissions.js",
           "functions/api/community-owner.js", "functions/api/account/submissions/claim.js") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^community return sources: PASS$", sqlite=True,
          read="Public attribution, moderation, edit and merge with synthetic accounts, SQLite and in-memory R2"),
    Check("community_refresh", "node", ("tools/test_community_refresh_runtime.mjs",),
          ("tools/test_community_refresh_runtime.mjs", "tools/atlas-module-fixture.mjs", "site/assets/app/view-sources.js",
           "site/assets/app/virtual-views.js", "site/assets/app/view-refresh.js", "site/assets/app/view-navigation.js",
           "site/assets/app/view-state.js", "site/assets/app/pending-search.js",
           "site/assets/app/community-codex.js", "site/assets/app/fav-codex.js",
           "site/assets/app/community-refresh.js", "site/assets/app/site-search.js", "site/assets/app/data.js"),
          r"^community refresh runtime: PASS$"),
    Check("community_share", "node", ("tools/test_community_codex_backend.mjs",),
          ("tools/test_community_codex_backend.mjs", "functions/_share.js", "site/strings.html",
           "site/assets/community/legacy-route.js", "site/assets/app/community-codex.js") + MODERATION_INPUTS,
          r"^community codex backend / legacy compatibility: PASS$"),
    Check("community_preview_catalog", "node", ("tools/test_community_preview_catalog.mjs",),
          ("tools/test_community_preview_catalog.mjs", "functions/_community-preview.js", "functions/api/community.js",
           "functions/api/community-likes/[id].js", "functions/_share.js", "site/assets/app/community-codex.js") + MODERATION_INPUTS,
          r"^community preview public catalog, isolated votes and featured moderation: PASS$"),
    Check("community_legacy_route", "node", ("tools/test_community_router_url.mjs",),
          ("tools/test_community_router_url.mjs", "site/assets/community/legacy-route.js", "site/assets/app/router.js"),
          r"^community router URL tests passed$"),
    Check("community_legacy_storage", "node", ("tools/test_community_favorites_store.mjs",),
          ("tools/test_community_favorites_store.mjs", "tools/favorites-library-test-loader.mjs",
           "site/assets/app/community-codex.js", "site/assets/app/community-refresh.js", "site/assets/community/constants.js",
           "site/assets/app/favorites-backup-core.js", "site/assets/app/favorites-backup-store.js",
           "site/assets/app/favorites-library-core.js", "site/assets/app/favorites-library-store.js", "site/assets/app/view-work.js"),
          r"^community favorites: legacy scalar IDs, raw recovery, migration retry and V2 round trip passed$"),
    Check("community_actions", "node", ("tools/test_community_actions.mjs",),
          ("tools/test_community_actions.mjs", "site/assets/app/community-actions.js",
           "site/assets/community/likes.js", "site/assets/community/submissions-host.js",
           "submissions-ui/src/model.js", "submissions-ui/src/edit.js", "submissions-ui/src/composer/access.js"),
          r"^community actions: PASS$"),
    Check("panel_registry", "node", ("tools/test_panel_registry.mjs",),
          ("tools/test_panel_registry.mjs", "site/assets/admin2/generated/admin.js") + PANEL_INPUTS,
          r"^panel registry: PASS$",
          read="Copy the two UI source trees and generated scripts to a local fixture. No build or network.",
          write="Temporary fixture only", source_trees=PANEL_TREES + ("admin-ui/src", "site/assets/admin2/generated")),
    Check("submissions_ui_bundle", "node", ("admin-ui/build.mjs", "--submissions", "--check"),
          PANEL_INPUTS + (
           "site/assets/app/report.js", "site/assets/app/feedback-progress.js", "site/assets/app/content-blocking-ui.js",
           "site/assets/app/favorites-view.js", "site/assets/app/favorites-panels.js", "site/assets/app/favorites-quick.js",
           "site/assets/app/account-ui.js", "site/assets/app/account-ui-dialog.js", "site/assets/community/my-submissions.js",
           "site/assets/community/submissions-host.js", "site/assets/app/community-actions.js",
           "site/assets/community/owner-records.js", "site/assets/community/dialog-shared.js"),
          r"^submissions UI bundle: PASS$", source_trees=PANEL_TREES,
          read="Verify the gallery, feedback, blocking, account, favorites, relay and submission panels with the shared Vue runtime offline. No install or build."),
    Check("community_favorites", "node", ("tools/test_favorites_community_migration.mjs",),
          ("tools/test_favorites_community_migration.mjs", "tools/favorites-library-test-loader.mjs", "site/assets/app/favorites-library-core.js",
           "site/assets/app/favorites-library-store.js", "site/assets/app/favorites-backup-core.js",
           "site/assets/app/favorites-backup-store.js"), r"^favorites community migration: all tests passed$"),
    Check("community_hub_backend", "node", ("tools/test_community_hub_backend.mjs",),
          ("tools/test_community_hub_backend.mjs", "functions/_community-hub.js", "functions/_community-owner.js",
           "functions/_community-notify.js", "functions/_notification.js", "functions/api/community-owner.js") + MODERATION_INPUTS,
          r"^community hub moderation, private ownership, activity, consent, retries and notification: PASS$",
          read="Public synthetic submissions and memory R2 with a notification fetch stub"),
    Check("community_moderation", "node", ("tools/test_community_moderation.mjs",),
          ("tools/test_community_moderation.mjs", "functions/_community-moderation.js", "functions/_community-style-review.js", "functions/_style-original.js",
           "functions/_community-notify.js", "functions/_admin-v2.js", "functions/_atlas_data.js",
           "functions/_notification.js", "functions/_community-owner.js", "functions/api/community-owner.js",
           "functions/api/moderate/community/[[path]].js") + MODERATION_INPUTS,
          r"^community moderation endpoint, modes, notices, downgrade and submit rate limit: PASS$", sqlite=True,
          read="Synthetic submissions, memory R2, SQLite :memory: with migration SQL and a notification fetch stub"),
    Check("community_amendment", "node", ("tools/test_community_amendment.mjs",),
          ("tools/test_community_amendment.mjs", "functions/_community-amendment.js", "functions/_community-moderation.js",
           "functions/_community-notify.js", "functions/_notification.js", "functions/_community-owner.js",
           "functions/api/community-owner.js", "functions/api/moderate/community/[[path]].js", "functions/_admin-v2.js",
           "functions/api/admin/v2/[[path]].js", "functions/api/account/submissions.js", "tools/store-test-env.mjs",
           "migrations/0009_submissions_feedback.sql", "migrations/0010_admin_ops.sql") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^community owner edits and amendment review: PASS$", sqlite=True,
          read="Synthetic submissions, memory R2, SQLite :memory: with migration SQL and a notification fetch stub"),
    Check("d1_store", "node", ("tools/test_d1_store.mjs",),
          ("tools/test_d1_store.mjs", "functions/_community-moderation.js", "functions/_community-notify.js",
           "functions/_notification.js", "functions/_community-owner.js", "functions/_community-hub.js") + MODERATION_INPUTS,
          r"^d1 store: PASS \([1-9][0-9]* cases\)$", sqlite=True, timeout=180,
          read="Synthetic submissions and feedback, counting memory R2, SQLite :memory: with migration SQL"),
    Check("community_nsfw_zone", "node", ("tools/test_community_nsfw_zone.mjs",),
          ("tools/test_community_nsfw_zone.mjs", "tools/store-test-env.mjs", "functions/_community-hub.js",
           "functions/_community-moderation.js", "functions/_account-submissions.js", "functions/api/account/submissions.js",
           "functions/api/moderate/community/[[path]].js", "functions/api/admin/v2/[[path]].js",
           "migrations/0010_admin_ops.sql") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^community NSFW zone: PASS$", sqlite=True,
          read="Synthetic submissions, one test account, memory R2, SQLite :memory: with migration SQL"),
    Check("community_moderation_d1", "node", ("tools/test_community_moderation.mjs", "--store=d1"),
          ("tools/test_community_moderation.mjs", "functions/_community-moderation.js", "functions/_community-style-review.js", "functions/_style-original.js",
           "functions/_community-notify.js", "functions/_admin-v2.js", "functions/_atlas_data.js",
           "functions/_notification.js", "functions/_community-owner.js", "functions/api/community-owner.js",
           "functions/api/moderate/community/[[path]].js") + MODERATION_INPUTS,
          r"^community moderation endpoint, modes, notices, downgrade and submit rate limit: PASS$", sqlite=True,
          read="Same flow as community_moderation with submission records in SQLite :memory:"),
    Check("community_hub_backend_d1", "node", ("tools/test_community_hub_backend.mjs", "--store=d1"),
          ("tools/test_community_hub_backend.mjs", "functions/_community-hub.js", "functions/_community-owner.js",
           "functions/_community-notify.js", "functions/_notification.js", "functions/api/community-owner.js") + MODERATION_INPUTS,
          r"^community hub moderation, private ownership, activity, consent, retries and notification: PASS$", sqlite=True,
          read="Same flow as community_hub_backend with submission records in SQLite :memory:"),
    Check("admin_community_d1", "node", ("tools/test_admin_community_backend.mjs", "--store=d1"),
          ("tools/test_admin_community_backend.mjs",) + MODERATION_INPUTS,
          r"^admin community memory flow: PASS$", sqlite=True),
    Check("community_submit_d1", "node", ("tools/test_community_submit_backend.mjs", "--store=d1"),
          ("tools/test_community_submit_backend.mjs", "site/assets/community/params-core.js") + MODERATION_INPUTS,
          r"^community submit backend: PASS$", sqlite=True),
    Check("account_submissions_d1", "node", ("tools/test_account_submissions.mjs", "--store=d1"),
          ("tools/test_account_submissions.mjs", "functions/_account-submissions.js", "functions/_community-owner.js",
           "functions/_community-hub.js", "functions/api/account/submissions.js", "functions/api/account/submissions/claim.js",
           "functions/api/community-owner.js") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^PASS account submissions: automatic links, explicit claims, scoped management, pagination, withdrawing and anonymizing on deletion$",
          sqlite=True, read="Same flow as account_submissions with submission records in SQLite :memory:"),
    Check("panel_styles", "node", ("tools/test_panel_styles.mjs",),
          ("tools/test_panel_styles.mjs", "site/assets/app/lazy-styles.js", "site/assets/community/dialog-shared.js"),
          r"^panel styles: PASS$", read="Synthetic document, link events and deterministic timers"),
    Check("linkage_admin", "node", ("--test", "--test-reporter=tap", "tools/test_linkage_admin.mjs"),
          ("tools/test_linkage_admin.mjs", "tools/store-test-env.mjs", "migrations/0010_admin_ops.sql",
           "functions/_admin-v2.js", "functions/_admin-community.js", "functions/api/admin/v2/[[path]].js",
           "functions/_community-artwork.js", "functions/_account-submissions.js", "functions/_store.js",
           "site/assets/admin/save-results.js", "site/assets/admin/api.js", "site/assets/admin/editor.js",
           "site/assets/community/generated/vue-runtime.js", "site/assets/community/png-metadata.js",
           "site/assets/community/params-core.js", "admin-ui/src/queue.js", "admin-ui/src/api.js",
           "admin-ui/src/state.js", "admin-ui/src/ui.js", "admin-ui/src/params-check.js", "admin-ui/src/pages/drawer.js",
           "admin-ui/src/pages/parts.js", "admin-ui/src/pages/plaza.js", "admin-ui/src/pages/feedback.js",
           "admin-ui/src/bus.js", "admin-ui/src/pages/accounts.js", "admin-ui/src/pages/amendments.js",
           "admin-ui/src/pages/link-dialog.js", "admin-ui/src/pages/merge-dialog.js", "admin-ui/src/pages/review.js",
           "admin-ui/src/pages/ReviewStyles.vue", "admin-ui/src/pages/StyleReviewCard.vue", "admin-ui/src/pages/style-reviews.js",
           "admin-ui/src/pages/settings.js", "admin-ui/src/pages/Settings.vue")
          + ACCOUNT_INPUTS + MODERATION_INPUTS,
          parser="node_test", sqlite=True, timeout=120, read="Admin UI modules, local fixtures, SQLite and in-memory buckets"),
    Check("admin_v2_backend", "node", ("tools/test_admin_v2_backend.mjs",),
          ("tools/test_admin_v2_backend.mjs", "functions/_admin-v2.js", "functions/_admin-style-reviews.js", "functions/api/admin/v2/[[path]].js",
           "functions/_account-submissions.js", "functions/_community-moderation.js")
          + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^admin v2 backend: PASS$", sqlite=True,
          read="Synthetic submissions, feedback and accounts in SQLite :memory:"),
    Check("admin_device", "node", ("tools/test_admin_device.mjs",),
          ("tools/test_admin_device.mjs", "functions/_admin-device.js", "functions/api/admin/device.js",
           "migrations/0015_admin_devices.sql", "functions/_engagements.js", "admin-ui/src/api.js",
           "admin-ui/src/App.vue", "admin-ui/src/shell/Login.vue") + COMMUNITY_AI_INPUTS,
          r"^Admin device sessions, duration, origin, revocation and role separation: PASS$", sqlite=True,
          read="Temporary SQLite and synthetic credentials with in-memory authorization requests"),
    Check("ai_models", "node", ("tools/test_ai_models.mjs",),
          ("tools/test_ai_models.mjs",) + COMMUNITY_AI_INPUTS,
          r"^Model directory, role separation, upload guards, approval, probes, activation and rollback: PASS$", sqlite=True,
          read="Synthetic model registries and runner messages against in-memory D1 and R2"),
    Check("community_zh", "node", ("tools/test_community_zh.mjs",),
          ("tools/test_community_zh.mjs", "site/assets/app/community-tag-zh.js", "site/assets/app/tag-zh.js",
           "site/assets/app/tag-zh-core.js", "site/assets/app/search-zh.js") + COMMUNITY_AI_INPUTS,
          r"^Community tag zh: word table, spend guards, shard endpoint, lightbox and search loading: PASS$", sqlite=True,
          read="Synthetic words, requests and shards in memory. No provider connections."),
    Check("community_work_stats", "node", ("tools/test_community_work_stats.mjs",),
          ("tools/test_community_work_stats.mjs", "tools/store-test-env.mjs", "migrations/0009_submissions_feedback.sql",
           "functions/_work-stats.js", "functions/api/community-work-stats.js",
           "functions/api/community.js", "functions/api/community-owner.js", "functions/api/account/submissions.js", "site/assets/community/work-stats.js",
           "site/assets/app/site-analytics.js", "submissions-ui/src/model.js", "migrations/0012_community_work_stats.sql")
          + ACCOUNT_INPUTS, r"^PASS community work stats$", sqlite=True,
          read="Synthetic submissions, memory R2 and SQLite :memory: with migration SQL"),
    Check("community_public_sync", "node", ("--test", "--test-reporter=tap", "tools/test_community_public_sync.mjs", "tools/test_store_transition.mjs"),
          ("tools/test_community_public_sync.mjs", "tools/test_store_transition.mjs", "functions/_admin-v2.js", "functions/_community-owner.js",
           "functions/api/moderate/community/[[path]].js", "functions/api/account/submissions.js",
           "functions/api/account/submissions/claim.js", "functions/api/community-owner.js",
           "functions/_community-moderation.js", "functions/_account-submissions.js", "functions/_share.js",
           "functions/r2/[[key]].js", "site/assets/app/community-codex.js", "site/assets/community/return-relations.js",
           "functions/api/admin/v2/[[path]].js", "migrations/0012_community_work_stats.sql") + MODERATION_INPUTS + ACCOUNT_INPUTS,
          parser="node_test", sqlite=True, timeout=120,
          read="SQLite triggers, memory R2, old deployments, stale rebuilds, visibility and recovery"),
    Check("admin_retirement", "node", ("--test", "--test-reporter=tap", "tools/test_admin_retirement.mjs"),
          ("tools/test_admin_retirement.mjs", "functions/_admin-v2.js", "functions/api/admin/v2/[[path]].js") + MODERATION_INPUTS,
          parser="node_test", sqlite=True, timeout=90,
          read="Legacy and current admin endpoints, write freeze, explicit rollback and operation logs in memory"),
    Check("community_merge_backend", "node", ("tools/test_community_merge_backend.mjs",),
          ("tools/test_community_merge_backend.mjs", "admin-ui/src/pages/merge-dialog.js", "functions/_community-merge.js", "functions/_store.js",
           "functions/_engagements.js", "functions/_admin-community.js", "functions/_community-owner.js",
           "functions/_share.js", "functions/api/community.js", "functions/api/admin/v2/[[path]].js",
           "migrations/0011_community_merge.sql") + ACCOUNT_INPUTS + MODERATION_INPUTS,
          r"^community merge backend: PASS$", sqlite=True,
          read="Synthetic submissions, two test accounts, memory R2 and SQLite :memory: with migration SQL"),
    Check("community_nominations", "python", ("-B", "-m", "unittest", "tools.test_community_nominations"),
          ("tools/test_community_nominations.py", "tools/import_community_nominations.py", "tools/pack_import_core.py",
           "tools/local_file_transaction.py", "tools/nai_default_tags.py", "tools/sd_metadata_inspector.py"),
          parser="unittest", write="Synthetic local atlas and media in temporary directories only"),
    Check("local_edition", "python", ("-B", "-m", "unittest", "tools.test_build_local_edition"),
          ("tools/test_build_local_edition.py", "tools/build_local_edition.py", "site/index.html",
           "tools/site_shell.py", "tools/local_edition_version.py",
           "LICENSE", "site/favicon.ico", "site/assets/favicon.svg", "site/assets/app/MODULE_MAP.md",
           "site/assets/icon-180.png", "site/assets/icon-192.png", "site/assets/icon-512.png",
           "site/assets/fonts/OFL.txt", "site/assets/fonts/atlas-intro-v1.woff2",
           "site/assets/app.js", "site/assets/app/startup.js", "site/assets/app/search-results.js",
           "site/assets/app/tag-relay-compose.js", "site/assets/app/lightbox.js") + PANEL_INPUTS,
          parser="unittest", source_trees=PANEL_TREES, read="Public site assets, panel source hashes and HTML plus synthetic demo data; no private books",
          write="Temporary offline site and archive; no installed application or production writes"),
    Check("search_benchmark", "node", ("tools/benchmark_search_v1.mjs",),
          ("tools/benchmark_search_v1.mjs", "tools/fixtures/search_benchmark.json", "site/data/codexes.json",
           "site/assets/app/search.js", "site/assets/app/search-directories.js", "site/assets/app/state.js",
           "site/assets/app/access.js", "site/assets/app/path-code.js"),
          r"^search V1 benchmark: PASS$", private_data=True, timeout=180,
          read="Private site/data/codexes.json and exactly its listed <id>.json files; source modules. No media.",
          blocked_marker=r"^search V1 benchmark: BLOCKED \(.+\)$"),
    Check("search_legacy_comparison", "node", ("tools/benchmark_search_v1.mjs", "--compare-legacy"),
          ("tools/benchmark_search_v1.mjs", "tools/fixtures/search_benchmark.json", "site/data/codexes.json",
           "site/assets/app/search.js", "site/assets/app/search-directories.js", "site/assets/app/state.js",
           "site/assets/app/access.js", "site/assets/app/path-code.js"),
          r"^search V1 benchmark: PASS$", private_data=True, timeout=180,
          read="Private JSON snapshot; legacy/current recall equality is required before same-input timings.",
          blocked_marker=r"^search V1 benchmark: BLOCKED \(.+\)$"),
)
PROFILES = {
    "artist_styles": ("artist_styles", "codex_head", "artist_style", "artist_style_counts", "artist_style_loading", "related_directory_route",
                      "codex_view_restore", "publish_safety", "publish_entrypoints", "data_source", "share_backend",
                      "module_preload", "cache_buster", "runner"),
    "p2": ("record_store_edges", "stable_entry_ids", "edit_server", "params_inflate_budget", "feedback_pagination", "feedback_pagination_ui",
           "history_resume", "tag_relay_rail", "browser_history", "history_storage", "resume_prompt", "favorites_route",
           "modal_layers", "modal_dismiss", "community_frontend", "community_frontend_low_risk",
           "admin_feedback", "feedback_list_budget", "feedback_list_client", "community_submit",
           "community_submit_recovery", "submission_guards", "submission_upload", "moderation_concurrency", "cache_buster", "runner"),
    "p1": ("record_store_edges", "local_tool_transactions", "strings_editor_state", "pei_editor_state", "python_tool_safety", "moderation_concurrency",
           "admin_community", "admin_feedback", "community_low_risk", "community_submit", "community_likes",
           "submission_guards", "submission_upload", "community_rebuild", "community_submit_recovery", "community_moderation", "feedback_list_budget",
           "d1_store", "community_moderation_d1", "community_hub_backend_d1", "admin_community_d1", "community_submit_d1", "account_submissions_d1", "admin_v2_backend", "community_merge_backend",
           "admin_device", "ai_models", "community_zh", "community_amendment", "community_nsfw_zone", "feedback_list_client", "cache_buster", "runner"),
    "r2_platform_safety": ("r2_platform_cli_safety", "r2_platform_worker", "runner", "cache_buster"),
    "r2_integration": ("r2_publisher", "r2_pool", "r2_protocol", "r2_compat", "r2_verifier_safety", "publish_safety", "publish_entrypoints",
                       "data_source", "data_proxy", "share_backend", "frontend_loading_recovery",
                       "r2_cas_local", "r2_cas_reader", "runner", "cache_buster"),
    "r2_cas": ("r2_cas_local", "r2_cas_reader", "runner", "publish_safety", "data_source", "data_proxy", "share_backend", "cache_buster"),
    "quick": ("cache_buster", "performance_budget", "motion_tokens", "mobile_css", "data_source", "initial_codex", "module_preload", "image_queue", "card_tier", "search_data", "search_directories", "browse_state", "view_results",
              "settings_storage", "masonry_viewport", "community_codex", "tag_relay_access", "admin_ui_bundle", "submissions_ui_bundle", "community_actions", "runner"),
    "ci": ("record_store_edges", "cache_buster", "motion_tokens", "mobile_css", "data_source", "book_parts_probe", "initial_codex", "module_preload", "image_queue",
           "card_tier", "card_images", "performance_budget", "performance_comparison", "site_performance", "site_analytics", "site_metrics_hooks", "site_bundle", "site_bundle_rules",
           "artist_styles", "codex_head", "artist_style", "artist_style_counts", "artist_style_loading", "related_directory_route", "codex_view_restore",
           "search_data", "search_directories", "browse_state", "view_results", "settings_storage", "favorites_route", "masonry_viewport", "entry_links", "card_shots", "image_overview", "runner",
           "category_order", "community_frontend", "atlas_access", "atlas_access_runtime",
           "favorites_view", "favorites_runtime", "entry_aliases", "browser_history", "history_storage",
           "stable_entry_ids", "params_inflate_budget", "feedback_pagination", "feedback_pagination_ui", "history_resume", "tag_relay_rail",
           "local_tool_transactions", "strings_editor_state", "pei_editor_state", "moderation_concurrency",
           "render_ui", "content_blocking", "blocking_manager_motion", "panel_styles", "linkage_admin", "page_glow", "card_depth", "tag_relay_cache", "tag_relay_access",
           "tag_relay_compose", "tag_relay_rollback", "storage_fence", "codex_matching",
           "tag_zh", "prompt_fragments", "relay_text",
           "data_proxy", "r2_proxy", "share_backend", "site_metrics_backend", "card_metrics", "site_search_observation", "site_metrics_production",
           "community_rebuild", "community_public_sync", "admin_retirement", "community_submit_recovery", "submission_upload", "community_codex", "community_refresh", "community_share",
           "community_return_matching", "community_return_samples", "community_return_composer", "community_return_sources",
           "community_favorites", "community_legacy_storage", "community_legacy_route", "community_actions",
           "community_hub_backend", "community_moderation", "community_preview_catalog", "model_taxonomy", "community_nominations", "local_edition", "nai_default_tags_community",
           "frontend_loading_recovery", "feedback_list_budget", "feedback_list_client", "ui_result_states",
           "publish_safety", "local_data", "search_benchmark_public", "nai_default_tags",
           "bound_2026_backend", "bound_2026_entry", "bound_2026_roster",
           "accounts_backend", "account_profile_backend", "account_submissions", "favorites_sync_backend", "favorites_sync_client", "account_ui_state",
           "favorites_backup_ui", "favorites_replace_confirmation", "favorites_capacity", "favorites_link_capacity",
           "d1_store", "community_moderation_d1", "community_hub_backend_d1", "admin_community_d1", "community_submit_d1", "account_submissions_d1",
           "admin_device", "ai_models", "community_zh", "admin_v2_backend", "admin_ui_bundle", "submissions_ui_bundle", "panel_registry", "community_merge_backend", "community_work_stats", "community_amendment", "community_nsfw_zone"),
    "windows": ("publish_entrypoints", "audit_entrypoints"),
    "baseline": ("search_benchmark", "search_legacy_comparison"),
}


def selected_checks(profile):
    by_id = {check.id: check for check in CHECKS}
    return [by_id[name] for name in PROFILES[profile]]


def safe_path(root, path):
    """Accept only paths below root, without symlinks, junctions or reparse points."""
    root = Path(root).resolve()
    candidate = Path(path)
    if not candidate.is_absolute():
        candidate = root / candidate
    candidate = Path(os.path.abspath(candidate))
    try:
        parts = candidate.relative_to(root).parts
    except ValueError as error:
        raise ValueError("path is outside repository") from error
    cursor = root
    for part in parts:
        cursor /= part
        try:
            info = cursor.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ValueError("symlink/junction/reparse point is not allowed: " + str(cursor))
    if not candidate.resolve().is_relative_to(root):
        raise ValueError("resolved path is outside repository")
    return candidate


def create_output_dir(root, requested=None):
    suffix = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:10]
    path = safe_path(root, requested or (Path("output/project-audit/checks") / suffix))
    if path == Path(root).resolve() or path.exists():
        raise ValueError("output directory already exists; choose a new run directory")
    path.parent.mkdir(parents=True, exist_ok=True)
    safe_path(root, path)  # Recheck newly created parent chain before exclusive creation.
    path.mkdir(exist_ok=False)
    (path / "logs").mkdir()
    return path


def clean_environment(source=None, runtime_paths=()):
    source = os.environ if source is None else source
    keep = {"SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ"}
    env = {key: value for key, value in source.items() if key.upper() in keep}
    directories = [str(Path(item).resolve().parent) for item in runtime_paths if item]
    system_root = next((value for key, value in env.items() if key.upper() == "SYSTEMROOT"), None)
    if os.name == "nt" and system_root:
        directories.extend([str(Path(system_root) / "System32"), system_root])
    elif os.name != "nt":
        directories.extend(["/usr/bin", "/bin"])
    env["PATH"] = os.pathsep.join(dict.fromkeys(directories))
    env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1", PYTHONIOENCODING="utf-8", NO_COLOR="1")
    return env


def run_process(argv, cwd, env, timeout):
    """Bound execution and terminate the whole child tree on timeout."""
    started = time.monotonic()
    options = {"start_new_session": True} if os.name != "nt" else {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    try:
        process = subprocess.Popen(argv, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **options)
    except OSError as error:
        return {"executed": False, "returncode": None, "timed_out": False, "seconds": 0,
                "output": str(error), "termination_error": None}
    timed_out = False
    termination_error = None
    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            if os.name == "nt":
                system_root = next((v for k, v in env.items() if k.upper() == "SYSTEMROOT"), "C:/Windows")
                killed = subprocess.run([str(Path(system_root) / "System32/taskkill.exe"), "/PID", str(process.pid), "/T", "/F"],
                                        env=env, capture_output=True, timeout=10)
                if killed.returncode:
                    termination_error = "taskkill returned " + str(killed.returncode)
                    process.kill()
            else:
                os.killpg(process.pid, signal.SIGKILL)
        except (OSError, subprocess.TimeoutExpired) as error:
            termination_error = str(error)
            process.kill()
        try:
            output, _ = process.communicate(timeout=5)
        except subprocess.TimeoutExpired as error:
            output = error.output or b""
            termination_error = "child pipes remained open after termination; descendants may remain"
            process.stdout.close()
    return {"executed": True, "returncode": process.returncode, "timed_out": timed_out,
            "seconds": round(time.monotonic() - started, 3), "output": output.decode("utf-8", "replace"),
            "termination_error": termination_error}


def discover_runtimes():
    paths = {"python": sys.executable, "node": shutil.which("node"), "git": shutil.which("git")}
    env = clean_environment(runtime_paths=paths.values())
    runtimes = {}
    for name, executable in paths.items():
        info = {"path": executable, "available": False, "version": None, "sqlite": False}
        if executable:
            probe = run_process([executable, "--version"], ROOT, env, 10)
            info["available"] = probe["returncode"] == 0 and not probe["timed_out"]
            info["version"] = probe["output"].strip()
            if name == "node" and info["available"]:
                sqlite = run_process([executable, "-e", "require('node:sqlite'); console.log('SQLITE_READY')"], ROOT, env, 10)
                info["sqlite"] = sqlite["returncode"] == 0 and not sqlite["timed_out"] and "SQLITE_READY" in sqlite["output"]
        runtimes[name] = info
    return runtimes, env


def check_inputs(check, root):
    inputs = list(check.inputs)
    errors = []
    # The command allowlist stays fixed. Record all inputs to the panel hashes,
    # including nested components, without maintaining another list of panels.
    for tree in check.source_trees:
        try:
            pending = [safe_path(root, tree)]
            while pending:
                for child in pending.pop().iterdir():
                    path = safe_path(root, child)
                    if path.is_dir():
                        pending.append(path)
                    elif path.is_file():
                        inputs.append(path.relative_to(root).as_posix())
        except (OSError, ValueError) as error:
            errors.append("source tree unavailable/invalid: " + str(error))
    if check.private_data:
        try:
            index = safe_path(root, "site/data/codexes.json")
            metas = json.loads(index.read_text(encoding="utf-8"))
            if not isinstance(metas, list) or not metas:
                raise ValueError("codexes.json must be a nonempty array")
            for meta in metas:
                identifier = str(meta.get("id", "")).strip() if isinstance(meta, dict) else ""
                if not re.fullmatch(r"[A-Za-z0-9_-]+", identifier):
                    raise ValueError("unsafe or missing codex id in private data index")
                inputs.append("site/data/" + identifier + ".json")
        except (OSError, ValueError) as error:
            errors.append("private fixture index unavailable/invalid: " + str(error))
    for name in inputs:
        try:
            if not safe_path(root, name).is_file():
                errors.append("missing required input: " + name)
        except ValueError as error:
            errors.append(str(error))
    return sorted(set(inputs)), errors


def classify(check, process):
    result = {"status": "FAIL", "reason": "", "unittest_cases_reported": None, "unittest_skipped": None}
    output = process["output"].replace("\r\n", "\n")
    counts = re.findall(r"^Ran (\d+) tests? in [0-9.]+s[ \t]*$", output, re.MULTILINE) if check.parser == "unittest" else []
    if len(counts) == 1:
        result["unittest_cases_reported"] = int(counts[0])
    skipped_counts = re.findall(r"^(?:OK|FAILED)\s*\([^\n]*\bskipped=(\d+)[^\n]*\)[ \t]*$", output, re.MULTILINE)
    if check.parser == "unittest":
        result["unittest_skipped"] = int(skipped_counts[0]) if len(skipped_counts) == 1 else 0
    if not process["executed"]:
        result.update(status="BLOCKED", reason="child could not start")
        return result
    if process["timed_out"]:
        result["reason"] = "timeout; required check did not complete"
        return result
    if check.id == "performance_budget":
        if __package__:
            from .performance_budget import parse_budget
        else:
            from performance_budget import parse_budget
        try:
            result["budget"] = parse_budget(output, process["returncode"])
        except ValueError as error:
            result["reason"] = str(error)
            return result
        if result["budget"]["status"] == "FAIL":
            result["reason"] = result["budget"]["message"]
            return result
    if process["returncode"] != 0:
        if (process["returncode"] == 2 and check.blocked_marker
                and len(re.findall(check.blocked_marker, output, re.MULTILINE)) == 1
                and not (check.marker and re.search(check.marker, output, re.MULTILINE))):
            result.update(status="BLOCKED" if check.required else "SKIP", reason="declared prerequisite/comparability condition not met")
            return result
        result["reason"] = "nonzero process exit"
        return result
    if check.parser == "unittest":
        summaries = re.findall(r"^OK(?: \(([^\n]*)\))?[ \t]*$", output, re.MULTILINE)
        if len(counts) != 1 or len(summaries) != 1:
            result["reason"] = "missing/ambiguous unittest Ran N + OK completion summary"
            return result
        skipped = re.search(r"skipped=(\d+)", summaries[0])
        result["unittest_skipped"] = int(skipped.group(1)) if skipped else 0
        if int(counts[0]) == 0:
            result["reason"] = "zero unittest cases"
            return result
        if result["unittest_skipped"]:
            result.update(status="BLOCKED" if check.required else "SKIP", reason="unittest skipped cases; not fully verified")
            return result
        if summaries[0]:
            result["reason"] = "unexpected unittest summary qualifiers: " + summaries[0]
            return result
    elif check.parser == "node_test":
        fields = ("tests", "pass", "fail", "cancelled", "skipped", "todo")
        summary = {}
        for field in fields:
            matches = re.findall(r"^# " + field + r" ([0-9]+)[ \t]*$", output, re.MULTILINE)
            if len(matches) != 1:
                result["reason"] = "missing/ambiguous Node test summary: " + field
                return result
            summary[field] = int(matches[0])
        result["node_test_cases_reported"] = summary["tests"]
        if not summary["tests"] or summary["fail"] or summary["cancelled"]:
            result["reason"] = "zero, failed or cancelled Node test cases"
            return result
        if summary["skipped"] or summary["todo"]:
            result.update(status="BLOCKED" if check.required else "SKIP", reason="Node test skipped/todo cases; not fully verified")
            return result
        if summary["pass"] != summary["tests"]:
            result["reason"] = "incomplete Node test pass count"
            return result
    else:
        # A successful marker cannot cancel an explicit skip elsewhere in a script.
        if re.search(r"\b(?:SKIP|SKIPPED)\b", output, re.IGNORECASE):
            result.update(status="BLOCKED" if check.required else "SKIP", reason="script reported skip; not verified")
            return result
        if not check.marker or len(re.findall(check.marker, output, re.MULTILINE)) != 1:
            result["reason"] = "missing/ambiguous expected script completion marker"
            return result
    result.update(status="PASS", reason=result.get("budget", {}).get("message", "expected completion evidence observed"))
    return result


def execute_check(check, root, runtimes, env, log_dir):
    inputs, errors = check_inputs(check, root)
    runtime = runtimes.get(check.runtime, {})
    result = {**asdict(check), "resolved_inputs": inputs, "executed": False, "status": "BLOCKED",
              "reason": "", "argv": [], "returncode": None, "seconds": 0, "timed_out": False,
              "unittest_cases_reported": None, "unittest_skipped": None, "log": "logs/" + check.id + ".log"}
    if check.platform != "any" and check.platform != os.name:
        errors.append("requires platform " + check.platform)
    if not runtime.get("available"):
        errors.append("required runtime unavailable: " + check.runtime)
    if check.sqlite and not runtime.get("sqlite"):
        errors.append("required runtime feature unavailable: node:sqlite")
    if errors:
        result["status"] = "BLOCKED" if check.required else "SKIP"
        result["reason"] = "; ".join(errors)
        output = result["reason"] + "\n"
    else:
        result["argv"] = [runtime["path"], *check.args]
        process = run_process(result["argv"], root, env, check.timeout)
        output = process.pop("output")
        result.update(classify(check, {**process, "output": output}), **process)
    (Path(log_dir) / (check.id + ".log")).write_text(output, encoding="utf-8")
    return result


def snapshot_inputs(root, checks):
    """Hash declared sources and public UI assets, never scan business media or credentials."""
    names = {"tools/run_project_checks.py"}
    errors = []
    for check in checks:
        inputs, input_errors = check_inputs(check, root)
        names.update(inputs)
        errors.extend(check.id + ": " + error for error in input_errors)
    # Broader source snapshots cover transitive JS imports without pretending to
    # discover executable tests. Paths and hashes are evidence, not extra checks.
    scopes = [] if all(check.platform == "nt" for check in checks) else [("site/assets", {".js", ".css"}), ("functions", {".js"})]
    for scope, suffixes in scopes:
        try:
            start = safe_path(root, scope)
            if not start.is_dir():
                raise ValueError("missing source scope: " + scope)
            def scan_error(error):
                errors.append("source scan failed (" + scope + "): " + str(error))

            for directory, children, files in os.walk(start, followlinks=False, onerror=scan_error):
                for child in list(children):
                    safe_path(root, Path(directory) / child)
                for name in files:
                    path = Path(directory) / name
                    if path.suffix in suffixes:
                        names.add(path.relative_to(root).as_posix())
        except (OSError, ValueError) as error:
            errors.append("source scan failed (" + scope + "): " + str(error))
    fingerprints = {}
    for name in sorted(names):
        try:
            path = safe_path(root, name)
            content = path.read_bytes()
            fingerprints[name] = {"sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content)}
        except (OSError, ValueError) as error:
            fingerprints[name] = {"error": str(error)}
            errors.append("fingerprint failed (" + name + "): " + str(error))
    digest = hashlib.sha256(json.dumps(fingerprints, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    return {"sha256": digest, "files": fingerprints, "errors": errors,
            "source_scopes": [scope for scope, _ in scopes], "media_scanned": False}


def git_metadata(root, runtimes, env):
    git = runtimes.get("git", {})
    if not git.get("available"):
        return {"available": False, "reason": "Git unavailable; source file hashes still recorded"}
    result = {"available": True}
    prefix = [git["path"], "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false"]
    commands = {
        "head": ["rev-parse", "HEAD"],
        "status_tracked": ["status", "--porcelain=v1", "--untracked-files=no"],
        "diff_stat": ["diff", "--no-ext-diff", "--no-textconv", "--stat", "HEAD"],
        "diff_bytes": ["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD"],
    }
    for key, args in commands.items():
        probe = run_process(prefix + args, root, env, 15)
        if probe["returncode"] != 0 or probe["timed_out"]:
            result.update(available=False, reason="Git metadata command failed: " + key)
        elif key == "diff_bytes":
            result["diff_sha256"] = hashlib.sha256(probe["output"].encode("utf-8")).hexdigest()
        else:
            result[key] = probe["output"].strip()
    result["untracked_note"] = "Untracked files are not in git diff; declared source hashes include selected new files."
    return result


def summarize(results, evidence_stable=True):
    counts = Counter(result["status"] for result in results)
    failures = any(result["status"] == "FAIL" for result in results)
    blocked = not results or not evidence_stable or any(result["required"] and result["status"] != "PASS" for result in results)
    exit_code = 1 if failures else 2 if blocked else 0
    return {"status": "FAIL" if failures else "BLOCKED" if blocked else "PASS", "exit_code": exit_code,
            "counts": {state: counts[state] for state in STATES}, "selected_checks": len(results),
            "executed_check_scripts": sum(bool(result["executed"]) for result in results),
            "unittest_cases_reported": sum(result.get("unittest_cases_reported") or 0 for result in results),
            "unittest_skipped": sum(result.get("unittest_skipped") or 0 for result in results),
            "node_internal_assertion_count": None}


def markdown_report(report):
    summary = report["summary"]
    lines = ["# Selected project checks: " + summary["status"], "",
             "Scope: `" + report["profile"] + "`. Only the selected checks are covered.", "",
             "## Known baseline exclusions / limitations", ""]
    lines.extend("- " + value for value in KNOWN_BASELINE_LIMITS)
    lines += ["- Run `--profile baseline` to inspect these separately; they are not waived or considered passing.", "",
              "## Results", "", "| Check | State | Executed | Evidence / reason |", "| --- | --- | --- | --- |"]
    for result in report["checks"]:
        reason = result["reason"].replace("|", "\\|").replace("\n", " ")
        lines.append(f"| {result['id']} | {result['status']} | {result['executed']} | {reason}; [log]({result['log']}) |")
    lines += ["", f"Selected checks: {summary['selected_checks']}; executed check scripts: {summary['executed_check_scripts']}; "
              f"unittest cases reported: {summary['unittest_cases_reported']}; unittest skipped: {summary['unittest_skipped']}.",
              "Node internal assertion counts: unknown (not inferred from one script marker).", "",
              "Exit code: " + str(summary["exit_code"]) + "; evidence stable: " + str(report["evidence_stable"]) + ".", "",
              "HEAD: `" + str(report["git_before"].get("head", "unavailable")) + "`", "",
              "Source snapshot SHA-256: `" + report["inputs_before"]["sha256"] + "`", "",
              "Full argv, runtime versions, source hashes, declared side effects, and before/after evidence are in `report.json`.", "",
              "## Not verified", ""]
    lines.extend("- " + value for value in LIMITATIONS)
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=PROFILES, default="quick")
    parser.add_argument("--list", action="store_true", help="List selected checks and side effects; do not execute or write")
    parser.add_argument("--output-dir", help="New report directory inside the repository; never overwrite")
    args = parser.parse_args(argv)
    checks = selected_checks(args.profile)
    if args.list:
        print(json.dumps({"profile": args.profile, "checks": [asdict(check) for check in checks],
                          "known_baseline_limits": KNOWN_BASELINE_LIMITS, "limitations": LIMITATIONS}, ensure_ascii=True, indent=2))
        return 0
    try:
        output = create_output_dir(ROOT, args.output_dir)
    except (OSError, ValueError) as error:
        print("BLOCKED: invalid output directory: " + str(error), file=sys.stderr)
        return 2
    runtimes, env = discover_runtimes()
    before = snapshot_inputs(ROOT, checks)
    git_before = git_metadata(ROOT, runtimes, env)
    results = []
    for check in checks:
        print("RUN " + check.id, flush=True)
        result = execute_check(check, ROOT, runtimes, env, output / "logs")
        results.append(result)
        print(result["status"] + " " + check.id + ": " + result["reason"], flush=True)
    after = snapshot_inputs(ROOT, checks)
    git_after = git_metadata(ROOT, runtimes, env)
    stable = before["sha256"] == after["sha256"] and not before["errors"] and not after["errors"]
    # HEAD changes invalidate a run even when named file bytes happen to match.
    stable = stable and git_before.get("head") == git_after.get("head")
    report = {
        "schema_version": 1, "created_at_utc": datetime.now(timezone.utc).isoformat(), "profile": args.profile,
        "root": str(ROOT), "argv": sys.argv if argv is None else [str(Path(__file__)), *argv],
        "summary": summarize(results, stable), "checks": results, "runtimes": runtimes,
        "child_environment_keys": sorted(env), "git_before": git_before, "git_after": git_after,
        "inputs_before": before, "inputs_after": after, "evidence_stable": stable,
        "known_baseline_limits": KNOWN_BASELINE_LIMITS, "limitations": LIMITATIONS,
    }
    (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / "report.md").write_text(markdown_report(report), encoding="utf-8")
    for result in results:
        if result["status"] == "PASS" and result.get("budget", {}).get("status") == "WARN":
            message = result["reason"]
            if os.environ.get("GITHUB_ACTIONS") == "true":
                message = "::warning title=First-load JS::" + message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
            print(message, flush=True)
    print(report["summary"]["status"] + ": " + str(output / "report.md"), flush=True)
    return report["summary"]["exit_code"]


if __name__ == "__main__":
    raise SystemExit(main())
