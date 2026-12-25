import { Controller, Get, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AlertsModule } from './alerts/alerts.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ClientArchiveModule } from './clients/client-archive.js';
import { ClientsModule } from './clients/clients.module.js';
import { Public } from './common/auth.decorators.js';
import { databaseOptions } from './database/options.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { IncentivesModule } from './incentives/incentives.module.js';
import { MarketModule } from './market/market.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PortalModule } from './portal/portal.module.js';
import { ProductsModule } from './products/products.module.js';
import { QuotationsModule } from './quotations/quotations.module.js';
import { UsersModule } from './users/users.module.js';

@Controller('health')
class HealthController {
  @Public()
  @Get()
  health() {
    return { ok: true };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        ...databaseOptions(),
        // Apply pending migrations at startup.
        migrationsRun: process.env.MIGRATIONS_RUN !== 'false',
      }),
    }),
    AuthModule,
    UsersModule,
    ClientsModule,
    ClientArchiveModule,
    ProductsModule,
    OrdersModule,
    QuotationsModule,
    MarketModule,
    AlertsModule,
    PortalModule,
    DashboardModule,
    IncentivesModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
