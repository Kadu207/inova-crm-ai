# Especificação: Completeness omnichannel (WA, TG, Instagram, site)

**ID:** `035-omni-completeness`  
**Status:** implementado  
**Data:** 2026-11-26

Mensagens de WhatsApp, Telegram, Instagram e widget do site entram pelo Chatwoot → n8n `lead-inbound` → CRM. Grupos `@g.us` ficam com `isGroup`. Backfill idempotente e `sync-health` medem atraso.

Fora: envio pela UI do CRM; WABA (Spec 027).
