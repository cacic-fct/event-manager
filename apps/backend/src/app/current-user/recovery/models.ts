import { Field, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class ScheduleSession {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  name!: string;

  @Field(() => String, { nullable: true })
  emoji?: string | null;

  @Field(() => Date, { nullable: true })
  startDate?: Date | null;

  @Field(() => Date, { nullable: true })
  endDate?: Date | null;

  @Field(() => String, { nullable: true })
  locationName?: string | null;
}

@ObjectType()
export class ScheduleChange {
  cancellationSnapshot?: boolean;

  @Field(() => String)
  revision!: string;

  @Field(() => Boolean)
  reviewed!: boolean;

  @Field(() => String, { nullable: true })
  previousName?: string | null;

  @Field(() => String, { nullable: true })
  replacementId?: string | null;

  @Field(() => ScheduleSession)
  event!: ScheduleSession;

  @Field(() => String)
  kind!: string;

  @Field(() => Date, { nullable: true })
  previousStart?: Date;

  @Field(() => Date, { nullable: true })
  previousEnd?: Date;

  @Field(() => String, { nullable: true })
  previousLocation?: string | null;

  @Field(() => [ScheduleSession])
  conflicts!: ScheduleSession[];

  @Field(() => String, { nullable: true })
  majorEventId?: string | null;

  @Field(() => String, { nullable: true })
  eventGroupId?: string | null;

  @Field(() => Boolean)
  ranked!: boolean;

  @Field(() => Boolean)
  confirmed!: boolean;

  @Field(() => String, { nullable: true })
  restriction?: string | null;
}

@ObjectType()
export class ScheduleAlternative {
  @Field(() => String)
  name!: string;

  @Field(() => [ScheduleSession])
  events!: ScheduleSession[];
}

@ObjectType()
export class ScheduleSwitchReview {
  @Field(() => String)
  revision!: string;

  @Field(() => [ScheduleSession])
  leaving!: ScheduleSession[];

  @Field(() => [ScheduleSession])
  joining!: ScheduleSession[];

  @Field(() => Boolean)
  ranked!: boolean;
}
