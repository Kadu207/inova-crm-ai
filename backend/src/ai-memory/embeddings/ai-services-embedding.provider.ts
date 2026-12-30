import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { redactSecrets } from '../memory-sanitizer';
import { MEMORY_CONTENT_MAX } from '../dto/ai-memory.dto';
import { EmbeddingProvider } from './embedding-provider';
import { toVector } from './embedding.util';

interface EmbeddingResponse {
  embedding?: unknown;
  data?: Array<{ embedding?: unknown }>;
}

/**
 * Spec 075 fatia 3 — provedor de embeddings via `ai-services` (HTTP). Ativa apenas
 * com `AI_EMBEDDINGS_URL`. O texto é sanitizado antes de sair (sem segredo); erro,
 * timeout ou resposta inválida devolvem `null` → a busca degrada para textual.
 * `ai-services` é serviço interno do projeto (não é terceiro externo).
 */
export class AiServicesEmbeddingProvider implements EmbeddingProvider {
  private readonly logger = new Logger(AiServicesEmbeddingProvider.name);
  private readonly url: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  readonly model: string;

  constructor(config: ConfigService) {
    this.url = config.get<string>('AI_EMBEDDINGS_URL', '') ?? '';
    this.token =
      config.get<string>('AI_EMBEDDINGS_TOKEN', '') ||
      config.get<string>('AI_SERVICES_TOKEN', '') ||
      '';
    const rawTimeout = Number(config.get('AI_EMBEDDINGS_TIMEOUT_MS', '3000'));
    this.timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 3000;
    this.model = config.get<string>('AI_EMBEDDINGS_MODEL', 'ai-services') || 'ai-services';
  }

  get isEnabled(): boolean {
    return this.url.trim().length > 0;
  }

  async embed(text: string, tenantId = 'system'): Promise<number[] | null> {
    if (!this.isEnabled) return null;
    const input = redactSecrets(text ?? '')
      .slice(0, MEMORY_CONTENT_MAX)
      .trim();
    if (!input) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({ tenant_id: tenantId, input }),
      });
      if (!res.ok) {
        this.logger.warn(`embeddings HTTP ${res.status} — degradando para textual`);
        return null;
      }
      const data = (await res.json()) as EmbeddingResponse;
      return toVector(data.embedding ?? data.data?.[0]?.embedding);
    } catch (err) {
      this.logger.warn(
        `embeddings indisponível, degradando para textual: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
