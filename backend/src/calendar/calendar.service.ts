import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCalendarEventDto, UpdateCalendarEventDto } from './dto/calendar.dto';

type Provider = 'google' | 'outlook';

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
};

@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async list(tenantId: string, fromIso?: string, toIso?: string) {
    const from = fromIso ? new Date(fromIso) : startOfWeek(new Date());
    const to = toIso ? new Date(toIso) : endOfWeek(from);
    const events = await this.prisma.calendarEvent.findMany({
      where: { tenantId, startsAt: { gte: from, lte: to } },
      orderBy: { startsAt: 'asc' },
    });
    const tasks = await this.prisma.task.findMany({
      where: {
        tenantId,
        deletedAt: null,
        dueDate: { gte: from, lte: to },
      },
      select: { id: true, title: true, dueDate: true, status: true },
    });
    const taskItems = tasks
      .filter((task) => task.dueDate)
      .map((task) => ({
        id: `task:${task.id}`,
        title: task.title,
        startsAt: task.dueDate,
        endsAt: task.dueDate,
        type: 'task',
        provider: 'crm',
        status: task.status,
        readOnly: true,
      }));
    return { from, to, events, tasks: taskItems };
  }

  async create(tenantId: string, dto: CreateCalendarEventDto) {
    return this.prisma.calendarEvent.create({
      data: {
        tenantId,
        title: dto.title.trim(),
        startsAt: new Date(dto.startsAt),
        endsAt: new Date(dto.endsAt),
        allDay: dto.allDay ?? false,
        type: dto.type ?? 'meeting',
        notes: dto.notes,
        conversationId: dto.conversationId,
        leadId: dto.leadId,
        provider: 'crm',
      },
    });
  }

  async update(tenantId: string, id: string, dto: UpdateCalendarEventDto) {
    const existing = await this.prisma.calendarEvent.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException(`Event ${id} not found`);
    return this.prisma.calendarEvent.update({
      where: { id },
      data: {
        title: dto.title?.trim(),
        startsAt: dto.startsAt ? new Date(dto.startsAt) : undefined,
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        notes: dto.notes,
      },
    });
  }

  async remove(tenantId: string, id: string) {
    const existing = await this.prisma.calendarEvent.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException(`Event ${id} not found`);
    await this.prisma.calendarEvent.delete({ where: { id } });
  }

  connectUrl(provider: string): { url: string } {
    if (provider !== 'google' && provider !== 'outlook') {
      throw new BadRequestException('provider must be google or outlook');
    }
    const redirect = this.redirectUri();
    if (provider === 'google') {
      const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
      if (!clientId) {
        throw new ServiceUnavailableException('GOOGLE_CLIENT_ID is not configured');
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        scope: 'https://www.googleapis.com/auth/calendar.events',
      });
      return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` };
    }
    const clientId = this.config.get<string>('MICROSOFT_CLIENT_ID')?.trim();
    if (!clientId) {
      throw new ServiceUnavailableException('MICROSOFT_CLIENT_ID is not configured');
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: 'code',
      response_mode: 'query',
      scope: 'offline_access Calendars.ReadWrite User.Read',
    });
    return {
      url: `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`,
    };
  }

  async exchange(tenantId: string, userId: string, provider: Provider, code: string) {
    const tokens = await this.requestTokens(provider, code);
    const expiresAt = tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null;
    return this.prisma.calendarAccount.upsert({
      where: { tenantId_userId_provider: { tenantId, userId, provider } },
      create: {
        tenantId,
        userId,
        provider,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt,
      },
      update: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? undefined,
        expiresAt,
      },
    });
  }

  async sync(tenantId: string, userId: string) {
    const accounts = await this.prisma.calendarAccount.findMany({
      where: { tenantId, userId },
    });
    let imported = 0;
    for (const account of accounts) {
      const provider = account.provider as Provider;
      const items = await this.fetchExternal(provider, account.accessToken);
      for (const item of items) {
        await this.prisma.calendarEvent.upsert({
          where: {
            tenantId_provider_externalId: {
              tenantId,
              provider,
              externalId: item.externalId,
            },
          },
          create: {
            tenantId,
            title: item.title,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            provider,
            externalId: item.externalId,
            type: 'meeting',
          },
          update: {
            title: item.title,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
          },
        });
        imported += 1;
      }
    }
    return { accounts: accounts.length, imported };
  }

  private redirectUri(): string {
    return (
      this.config.get<string>('CALENDAR_OAUTH_REDIRECT')?.trim() ||
      'https://crm.inovatitech.com.br/agenda'
    );
  }

  private async requestTokens(provider: Provider, code: string): Promise<TokenResponse> {
    if (provider === 'google') {
      const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
      const clientSecret = this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim();
      if (!clientId || !clientSecret) {
        throw new ServiceUnavailableException('Google OAuth is not configured');
      }
      return this.postForm('https://oauth2.googleapis.com/token', {
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: this.redirectUri(),
        grant_type: 'authorization_code',
      });
    }
    const clientId = this.config.get<string>('MICROSOFT_CLIENT_ID')?.trim();
    const clientSecret = this.config.get<string>('MICROSOFT_CLIENT_SECRET')?.trim();
    if (!clientId || !clientSecret) {
      throw new ServiceUnavailableException('Microsoft OAuth is not configured');
    }
    return this.postForm('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: this.redirectUri(),
      grant_type: 'authorization_code',
    });
  }

  private async postForm(url: string, body: Record<string, string>): Promise<TokenResponse> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    if (!response.ok) {
      throw new BadRequestException(`Calendar OAuth failed (${response.status})`);
    }
    return (await response.json()) as TokenResponse;
  }

  private async fetchExternal(provider: Provider, accessToken: string) {
    if (provider === 'google') {
      const response = await fetch(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=50&singleEvents=true&orderBy=startTime',
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!response.ok) return [];
      const json = (await response.json()) as {
        items?: Array<{
          id: string;
          summary?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
        }>;
      };
      return (json.items ?? []).map((item) => ({
        externalId: item.id,
        title: item.summary || 'Evento Google',
        startsAt: new Date(item.start?.dateTime || item.start?.date || Date.now()),
        endsAt: new Date(item.end?.dateTime || item.end?.date || Date.now()),
      }));
    }
    const response = await fetch('https://graph.microsoft.com/v1.0/me/events?$top=50', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) return [];
    const json = (await response.json()) as {
      value?: Array<{
        id: string;
        subject?: string;
        start?: { dateTime?: string };
        end?: { dateTime?: string };
      }>;
    };
    return (json.value ?? []).map((item) => ({
      externalId: item.id,
      title: item.subject || 'Evento Outlook',
      startsAt: new Date(item.start?.dateTime || Date.now()),
      endsAt: new Date(item.end?.dateTime || Date.now()),
    }));
  }
}

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfWeek(from: Date): Date {
  const copy = new Date(from);
  copy.setDate(copy.getDate() + 7);
  return copy;
}
