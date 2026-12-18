-- The Bot Barang Masuk was cancelled before it saved anything: WA Barang Masuk stays in the WA group
-- and its Sheet. Removes the service-only bot path added by 20261218090000_stock_opname_bot_receipts.sql.
drop function if exists public.stock_opname_bot_receipt(uuid, uuid, jsonb);
drop function if exists public.stock_opname_bot_link(uuid, uuid);
drop table if exists private.so_bot;
