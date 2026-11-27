# Especificação: Sync Google e Outlook

**ID:** `037-calendar-oauth`  
**Status:** implementado  
**Data:** 2026-11-26

OAuth por usuário (`GOOGLE_*`, `MICROSOFT_*`, redirect `/agenda`). `POST /calendar/sync` importa eventos externos como `CalendarEvent` com `externalId`. Sem credenciais a conexão responde 503 e a agenda nativa continua.
