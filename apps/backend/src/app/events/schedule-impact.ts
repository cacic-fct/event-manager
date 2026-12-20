import { Field, Int, ObjectType } from '@nestjs/graphql';
import type { Prisma } from '@prisma/client';
import { overlaps } from '../current-user/recovery/changes';

@ObjectType()
export class ImpactScenario {
  @Field(() => Date)
  startDate!: Date;

  @Field(() => Date)
  endDate!: Date;

  @Field(() => Int)
  conflicts!: number;

  @Field(() => Int)
  newConflicts!: number;

  @Field(() => Int)
  resolved!: number;

  @Field(() => [String])
  rooms!: string[];

  @Field(() => [String])
  speakers!: string[];
}

@ObjectType()
export class ScheduleImpact {
  @Field(() => Int)
  participants!: number;

  @Field(() => Int)
  pending!: number;

  @Field(() => Int)
  sessions!: number;

  @Field(() => [ImpactScenario])
  scenarios!: ImpactScenario[];

  @Field(() => [String])
  warnings!: string[];

  @Field(() => Boolean)
  scoped!: boolean;
}

export const impactSelect = {
  id: true,
  name: true,
  startDate: true,
  endDate: true,
  eventGroupId: true,
  locationName: true,
  isVirtual: true,
  subscriptions: { where: { deletedAt: null, person: { deletedAt: null } }, select: { personId: true } },
  majorEventSelections: {
    where: {
      deletedAt: null,
      subscription: {
        deletedAt: null,
        person: { deletedAt: null },
        subscriptionStatus: { in: ['WAITING_RECEIPT_UPLOAD', 'RECEIPT_UNDER_REVIEW'] },
      },
    },
    select: { subscription: { select: { personId: true } } },
  },
  lecturers: { where: { person: { deletedAt: null } }, select: { personId: true } },
} satisfies Prisma.EventSelect;

export type ImpactEvent = Prisma.EventGetPayload<{ select: typeof impactSelect }>;

function room(event: ImpactEvent) {
  return event.isVirtual ? null : event.locationName?.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function collisions(targets: ImpactEvent[], others: ImpactEvent[]) {
  const people = new Set<string>();
  const rooms = new Set<string>();
  const speakers = new Set<string>();
  const pairs = new Map<string, Set<string>>();
  for (const [index, target] of targets.entries()) {
    const attending = new Set(target.subscriptions.map((item) => item.personId));
    const teaching = new Set(target.lecturers.map((item) => item.personId));
    for (const other of [...others, ...targets.slice(index + 1)]) {
      if (!overlaps(target, other)) continue;
      const label = targets.length > 1 ? target.name + ' e ' + other.name : other.name;
      if (room(target) && room(target) === room(other)) rooms.add(label);
      if (other.lecturers.some((item) => teaching.has(item.personId))) speakers.add(label);
      if (target.eventGroupId && target.eventGroupId === other.eventGroupId) continue;
      const key = JSON.stringify([target.id, other.id]);
      const shared = new Set<string>();
      for (const { personId } of other.subscriptions) {
        if (!attending.has(personId)) continue;
        people.add(personId);
        shared.add(personId);
      }
      if (shared.size) pairs.set(key, shared);
    }
  }
  return { people, pairs, rooms: [...rooms], speakers: [...speakers] };
}

export function scenarios(saved: ImpactEvent[], proposed: ImpactEvent[], others: ImpactEvent[]): ImpactScenario[] {
  if (!proposed.length) return [];
  const baseline = collisions(saved, others);
  return [0, -60, -30, 30, 60].map((minutes) => {
    const shifted = proposed.map((event) => ({
      ...event,
      startDate: new Date(+event.startDate + minutes * 60000),
      endDate: new Date(+event.endDate + minutes * 60000),
    }));
    const { people, pairs, rooms, speakers } = collisions(shifted, others);
    const added = new Set<string>();
    for (const [key, ids] of pairs) {
      for (const id of ids) if (!baseline.pairs.get(key)?.has(id)) added.add(id);
    }
    return {
      startDate: new Date(Math.min(...shifted.map((event) => +event.startDate))),
      endDate: new Date(Math.max(...shifted.map((event) => +event.endDate))),
      conflicts: people.size,
      newConflicts: added.size,
      resolved: [...baseline.people].filter((id) => !people.has(id)).length,
      rooms,
      speakers,
    };
  });
}

const ruleLabels = {
  audience: 'Público autorizado',
  audienceCourseCodes: 'Cursos autorizados',
  majorEventId: 'Vínculo com grande evento',
  eventGroupId: 'Grupo de atividades',
  attendanceEligibility: 'Quem pode registrar presença',
  requiresImageLicenseAgreement: 'Termo de uso de imagem',
  allowSubscription: 'Inscrição disponível',
  autoSubscribe: 'Inscrição automática',
  subscriptionStartDate: 'Abertura das inscrições',
  subscriptionEndDate: 'Fim das inscrições',
  slots: 'Limite de vagas',
  shouldCollectAttendance: 'Coleta de presença',
  regularAttendancePriceTierIds: 'Faixas de presença regular',
  isPubliclyListed: 'Visibilidade na programação',
  isOnlineAttendanceAllowed: 'Presença on-line',
  onlineAttendanceStartDate: 'Início da presença on-line',
  onlineAttendanceEndDate: 'Fim da presença on-line',
  shouldAllowOralAttendance: 'Presença oral',
  creditMinutes: 'Carga horária em minutos',
  shouldIssueCertificate: 'Emissão de certificado',
  shouldIssuePartialCertificate: 'Certificado parcial',
  shouldIssueCertificateForEachEvent: 'Certificado por atividade',
  shouldIssueCertificateForNonPayingAttendees: 'Certificado para não pagantes',
  shouldIssueCertificateForNonSubscribedAttendees: 'Certificado para não inscritos',
};

function display(value: unknown): string {
  if (value == null) return 'sem definição';
  if (typeof value === 'boolean') return value ? 'sim' : 'não';
  if (value instanceof Date) return value.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return String(value);
}

export function ruleChanges(saved: object, input: object) {
  const messages: string[] = [];
  for (const [key, label] of Object.entries(ruleLabels)) {
    if (!(key in input) || !(key in saved)) continue;
    const before: unknown = Reflect.get(saved, key);
    const after: unknown = Reflect.get(input, key);
    if (after === undefined || JSON.stringify(before) === JSON.stringify(after)) continue;
    if (key.endsWith('Id') || Array.isArray(after) || key === 'attendanceEligibility' || key === 'audience') {
      messages.push(label + ' mudou. Revise o acesso dos participantes.');
    } else {
      messages.push(label + ' mudou de ' + display(before) + ' para ' + display(after) + '.');
    }
  }
  return messages;
}
