import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from '../auth/roles.guard';
import { CalendarController } from '../calendar/calendar.controller';
import { FinanceController } from '../finance/finance.controller';
import { IdentityController } from './identity.controller';

function contextFor(handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
}

describe('backend access control (users, permissions, agenda, finance)', () => {
  const guard = new RolesGuard(new Reflector());

  it.each([
    ['list users', IdentityController.prototype.findAll],
    ['permissions matrix', IdentityController.prototype.permissions],
    ['create user', IdentityController.prototype.create],
    ['update user', IdentityController.prototype.update],
    ['finance list', FinanceController.prototype.findAll],
    ['availability config read', CalendarController.prototype.availabilityConfig],
    ['availability config write', CalendarController.prototype.updateAvailabilityConfig],
  ])('denies SUPPORT on %s at the API guard', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['create event', CalendarController.prototype.create],
    ['update event/status', CalendarController.prototype.update],
    ['confirm request', CalendarController.prototype.confirmBookingRequest],
    ['reject request', CalendarController.prototype.rejectBookingRequest],
    ['cancel event', CalendarController.prototype.remove],
    ['export agenda', CalendarController.prototype.exportCsv],
  ])('denies VIEWER on agenda write %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.VIEWER))).toThrow(
      ForbiddenException,
    );
  });

  // Spec 048: SUPPORT só visualiza a agenda; escrita é do gestor/comercial.
  it.each([
    ['list events', CalendarController.prototype.list],
    ['technicians', CalendarController.prototype.technicians],
  ])('allows SUPPORT to view agenda: %s', (_name, handler) => {
    expect(guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toBe(true);
  });

  it.each([
    ['create event', CalendarController.prototype.create],
    ['update event/status', CalendarController.prototype.update],
    ['confirm request', CalendarController.prototype.confirmBookingRequest],
    ['reject request', CalendarController.prototype.rejectBookingRequest],
    ['cancel event', CalendarController.prototype.remove],
    ['export agenda', CalendarController.prototype.exportCsv],
  ])('denies SUPPORT on agenda write %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toThrow(
      ForbiddenException,
    );
  });
});
