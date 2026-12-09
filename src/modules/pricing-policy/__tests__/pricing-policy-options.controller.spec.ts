import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../../core/database/prisma.service';
import { PricingPolicyService } from '../pricing-policy.service';
import { AdminPricingPolicyController } from '../pricing-policy.controller';

const OPTIONS = {
  facilityTiers: [
    {
      tier: 'CENTRAL' as const,
      label: 'CSYT tuyến trung ương',
      items: ['Bệnh viện Hạng Đặc biệt', 'Bệnh viện Hạng I'],
    },
  ],
  doctorGroups: [{ group: 'BASIC' as const, label: 'Bác sĩ đa khoa (BS)' }],
};

describe('AdminPricingPolicyController.getOptions', () => {
  let controller: AdminPricingPolicyController;
  let service: { getPricingOptions: jest.Mock };

  beforeEach(async () => {
    service = { getPricingOptions: jest.fn().mockResolvedValue(OPTIONS) };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminPricingPolicyController],
      providers: [
        { provide: PricingPolicyService, useValue: service },
        { provide: JwtService, useValue: {} },
        { provide: PrismaService, useValue: {} },
        Reflector,
      ],
    }).compile();

    controller = module.get<AdminPricingPolicyController>(AdminPricingPolicyController);
  });

  it('trả danh mục phụ thu từ PricingPolicyService.getPricingOptions', async () => {
    const result = await controller.getOptions();

    expect(result).toEqual(OPTIONS);
    expect(service.getPricingOptions).toHaveBeenCalledTimes(1);
  });

  it('đăng ký route GET /options', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AdminPricingPolicyController.prototype.getOptions),
    ).toBe('options');
    expect(
      Reflect.getMetadata(METHOD_METADATA, AdminPricingPolicyController.prototype.getOptions),
    ).toBe(RequestMethod.GET);
  });
});
