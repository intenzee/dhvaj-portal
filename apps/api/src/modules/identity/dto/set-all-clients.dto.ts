import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class SetAllClientsDto {
  @ApiProperty({ description: 'true = this Partner or Manager sees and works every client.' })
  @IsBoolean()
  seesAllClients!: boolean;
}
