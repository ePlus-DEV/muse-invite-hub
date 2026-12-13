# Telegram Worker cutover

Before merging, confirm that the production Worker uses the existing BOT_DB database and that MUSE_BOT_DB_ID matches its UUID. The previous adapter copied durable records only on access. An inactive subscriber may still be missing from D1.

1. During a quiet maintenance window, pause updates and notification delivery. Back up D1. Compare current private source keys with bot_state for profile:, notify:baseline and notify:sent:. Exclude deleted profiles and revoked subscriptions. Never restore a stale snapshot.
2. If all records are present, skip import. Otherwise prepare a private JSON array of reviewed missing records with string fields key and value, preserving the raw stored strings. Keep both files outside the checkout. From telegram/ run `node import-state.mjs /private/missing.json /private/missing.sql`. The converter uses no network access. The SQL contains private data even though values are hex encoded.
3. Review and apply the SQL to the existing bot_state table in the verified D1 database using the approved database console or CLI. Existing keys win. Verify all reviewed keys are present, including the notification baseline and sent markers. Resolve discrepancies before deployment. Securely discard temporary files.
4. Deploy the Worker and check /version, a returning subscriber, webhook deduplication and notification delivery. Resume traffic. The old namespace remains detached. Remove the obsolete namespace ID build variable. Keep backups under the existing retention policy. Roll back only to a version that uses the same D1 database.
