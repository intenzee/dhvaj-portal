import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module';
import { AuditModule } from '../audit/audit.module';
import { TeamWorkController } from './team-work.controller';
import { TeamWorkService } from './team-work.service';

/** Change list 13 — Team work. */
@Module({
  imports: [AuditModule, AttendanceModule],
  controllers: [TeamWorkController],
  providers: [TeamWorkService],
})
export class TeamWorkModule {}
