import { NextResponse, type NextRequest } from 'next/server';
import { isTechnicianHost } from '@/lib/pwa-tecnico';

/**
 * Spec 044 — em slatec.inovatitech.com.br a raiz abre o app do técnico.
 * Qualquer outro host/rota passa intacto (o CRM não muda). O DNS/ingress
 * do slatec é passo de Carlos (docs/pwa-tecnico-slatec.md); sem ele, este
 * middleware simplesmente nunca vê esse host.
 */
export function middleware(request: NextRequest) {
  if (isTechnicianHost(request.headers.get('host')) && request.nextUrl.pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = '/app-tecnico';
    return NextResponse.rewrite(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/'],
};
