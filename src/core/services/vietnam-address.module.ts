import { Module } from '@nestjs/common';
import { VietnamAddressService } from './vietnam-address.service';

@Module({
  providers: [VietnamAddressService],
  exports: [VietnamAddressService],
})
export class VietnamAddressModule {}
