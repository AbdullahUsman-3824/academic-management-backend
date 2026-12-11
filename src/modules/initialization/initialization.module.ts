import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { SystemSettingsModule } from '../system-settings/system-settings.module';
import { InitializationController } from './controllers/initialization.controller';
import { InitializationImportService } from './services/initialization-import.service';
import { InitializationValidationService } from './services/initialization-validation.service';
import { InitializationService } from './services/initialization.service';

@Module({
  imports: [DatabaseModule, SystemSettingsModule],
  controllers: [InitializationController],
  providers: [
    InitializationService,
    InitializationValidationService,
    InitializationImportService,
  ],
})
export class InitializationModule {}
