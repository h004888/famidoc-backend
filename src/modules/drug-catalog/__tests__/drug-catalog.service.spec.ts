import { HttpStatus } from '@nestjs/common';
import 'reflect-metadata';
import { DrugCatalogErrorCode } from '../../../core/constants/error-codes.constant';
import { AdminDrugCatalogController } from '../admin-drug-catalog.controller';
import { DrugCatalogController } from '../drug-catalog.controller';
import { DrugCatalogService } from '../drug-catalog.service';

const doctorActor = {
  id: 'doc-user-1',
  role: 'DOCTOR',
} as any;

function makeService() {
  const prisma: any = {
    doctor: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'doc-1',
        facilityId: 'fac-1',
      }),
    },
    drugCatalogItem: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }: any) => ({
        id: 'drug-new-1',
        ...data,
      })),
      update: jest.fn().mockImplementation(async ({ where, data }: any) => ({
        id: where.id,
        ...data,
      })),
      delete: jest.fn().mockImplementation(async ({ where }: any) => ({
        id: where.id,
      })),
      upsert: jest.fn().mockImplementation(async ({ create }: any) => ({
        id: 'drug-upserted',
        ...create,
      })),
    },
    prescriptionDetail: {
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
    $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
  };

  const service = new DrugCatalogService(prisma);
  return { service, prisma };
}

describe('DrugCatalogService', () => {
  it('importRows upsert theo registrationNumber, đếm created/updated và bỏ qua bản ghi PENDING_REVIEW', async () => {
    const { service, prisma } = makeService();
    prisma.drugCatalogItem.findUnique
      .mockResolvedValueOnce({ id: 'existing-1', status: 'ACTIVE' })
      .mockResolvedValueOnce(null);

    const res = await service.importRows([
      {
        registrationNumber: 'VD-111',
        brandName: 'Thuốc A',
        activeIngredient: 'Hoạt chất A',
        strength: '500mg',
        dosageForm: 'Viên nén',
        unit: 'Viên',
      },
      {
        registrationNumber: 'VD-222',
        brandName: 'Thuốc B',
        activeIngredient: 'Hoạt chất B',
        strength: '250mg',
        dosageForm: 'Viên nang',
        unit: 'Viên',
      },
    ]);

    expect(prisma.drugCatalogItem.upsert).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ created: 1, updated: 1, errors: [] });
  });

  it('search trả ACTIVE + PENDING_REVIEW cùng cơ sở, tối đa 20, không trả REJECTED hoặc cơ sở khác', async () => {
    const { service, prisma } = makeService();
    prisma.drugCatalogItem.findMany.mockResolvedValueOnce([
      {
        id: 'd-1',
        registrationNumber: 'VD-111',
        brandName: 'Paracetamol 500',
        activeIngredient: 'Paracetamol',
        strength: '500mg',
        dosageForm: 'Viên nén',
        unit: 'Viên',
        status: 'ACTIVE',
      },
    ]);

    const items = await service.search('para', doctorActor);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'd-1', status: 'ACTIVE' });
    expect(prisma.drugCatalogItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 20,
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { status: 'ACTIVE' },
                { status: 'PENDING_REVIEW', facilityId: 'fac-1' },
              ],
            },
          ]),
        }),
      }),
    );
  });

  it('submitManual tạo PENDING_REVIEW; nếu đã có ACTIVE trùng brandName+strength (case-insensitive) -> trả bản ACTIVE', async () => {
    const { service, prisma } = makeService();
    const created = await service.submitManual(doctorActor, {
      brandName: 'Thuốc Mới',
      activeIngredient: 'Hoạt chất M',
      strength: '100mg',
      dosageForm: 'Viên nén',
      unit: 'Viên',
    });
    expect(created.status).toBe('PENDING_REVIEW');
    expect(prisma.drugCatalogItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING_REVIEW',
          createdByDoctorId: 'doc-1',
          facilityId: 'fac-1',
        }),
      }),
    );

    prisma.drugCatalogItem.create.mockClear();
    prisma.drugCatalogItem.findFirst.mockResolvedValueOnce({
      id: 'active-1',
      brandName: 'Thuốc Mới',
      strength: '100mg',
      status: 'ACTIVE',
    });
    const existing = await service.submitManual(doctorActor, {
      brandName: 'thuốc mới',
      activeIngredient: 'Hoạt chất M',
      strength: '100MG',
      dosageForm: 'Viên nén',
      unit: 'Viên',
    });
    expect(existing.id).toBe('active-1');
    expect(prisma.drugCatalogItem.create).not.toHaveBeenCalled();
  });

  it('approve, reject, merge và lỗi DRUG_ALREADY_REVIEWED / DRUG_NOT_FOUND', async () => {
    const { service, prisma } = makeService();

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce(null);
    await expect(service.approve('missing')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      errorCode: DrugCatalogErrorCode.DRUG_NOT_FOUND,
    });

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-active',
      status: 'ACTIVE',
    });
    await expect(service.approve('d-active')).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      errorCode: DrugCatalogErrorCode.DRUG_ALREADY_REVIEWED,
    });

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-pending',
      status: 'PENDING_REVIEW',
    });
    await service.approve('d-pending');
    expect(prisma.drugCatalogItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'd-pending' },
        data: { status: 'ACTIVE' },
      }),
    );

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-pending-2',
      status: 'PENDING_REVIEW',
    });
    await service.reject('d-pending-2', 'Trùng');
    expect(prisma.drugCatalogItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'd-pending-2' },
        data: { status: 'REJECTED' },
      }),
    );

    prisma.drugCatalogItem.findUnique
      .mockResolvedValueOnce({ id: 'P', status: 'PENDING_REVIEW' })
      .mockResolvedValueOnce({ id: 'A', status: 'ACTIVE' });
    await service.merge('P', 'A');
    expect(prisma.drugCatalogItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'P' },
        data: { status: 'REJECTED', mergedIntoId: 'A' },
      }),
    );
    expect(prisma.prescriptionDetail.updateMany).toHaveBeenCalledWith({
      where: { drugCatalogItemId: 'P' },
      data: { drugCatalogItemId: 'A' },
    });
  });

  it('search với actor ADMIN không truy vấn bảng doctor và chỉ tìm thuốc ACTIVE', async () => {
    const { service, prisma } = makeService();
    const adminActor = { id: 'admin-1', role: 'ADMIN' } as any;

    await service.search('para', adminActor);

    expect(prisma.doctor.findUnique).not.toHaveBeenCalled();
    expect(prisma.drugCatalogItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [{ status: 'ACTIVE' }],
            },
          ]),
        }),
      }),
    );
  });

  it('DrugCatalogController cấp quyền @Roles DOCTOR+ADMIN cho search và chỉ DOCTOR cho submitManual', () => {
    const searchRoles = Reflect.getMetadata(
      'allowedRoles',
      DrugCatalogController.prototype.search,
    );
    const manualRoles = Reflect.getMetadata(
      'allowedRoles',
      DrugCatalogController.prototype.submitManual,
    );

    expect(searchRoles).toEqual(['DOCTOR', 'ADMIN']);
    expect(manualRoles).toEqual(['DOCTOR']);
  });

  it('listCatalog trả tối đa 50 thuốc ACTIVE khi q rỗng và tìm theo tên/hoạt chất/GPLH/hàm lượng/dạng bào chế khi có q', async () => {
    const { service, prisma } = makeService();

    await service.listCatalog('');
    expect(prisma.drugCatalogItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'ACTIVE' },
        take: 50,
        orderBy: { brandName: 'asc' },
      }),
    );

    await service.listCatalog('500 mg');
    expect(prisma.drugCatalogItem.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'ACTIVE',
          OR: expect.arrayContaining([
            { brandName: { contains: '500 mg', mode: 'insensitive' } },
            { strength: { contains: '500 mg', mode: 'insensitive' } },
            { dosageForm: { contains: '500 mg', mode: 'insensitive' } },
          ]),
        }),
        take: 50,
      }),
    );
  });

  it('update chỉnh sửa thông tin thuốc và trả 404 nếu không tồn tại', async () => {
    const { service, prisma } = makeService();

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.update('missing-id', { brandName: 'Thuốc mới' }),
    ).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      errorCode: DrugCatalogErrorCode.DRUG_NOT_FOUND,
    });

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-1',
      status: 'ACTIVE',
      brandName: 'Cũ',
    });
    const updated = await service.update('d-1', {
      registrationNumber: ' vd-999 ',
      brandName: ' Paracetamol Extra ',
      activeIngredient: ' Paracetamol ',
      strength: ' 500mg ',
      dosageForm: ' Viên nén ',
      unit: ' Viên ',
    });
    expect(prisma.drugCatalogItem.update).toHaveBeenCalledWith({
      where: { id: 'd-1' },
      data: {
        registrationNumber: 'VD-999',
        brandName: 'Paracetamol Extra',
        activeIngredient: 'Paracetamol',
        strength: '500mg',
        dosageForm: 'Viên nén',
        unit: 'Viên',
      },
    });
    expect(updated).toMatchObject({
      id: 'd-1',
      registrationNumber: 'VD-999',
      brandName: 'Paracetamol Extra',
    });
  });

  it('remove xóa mềm sang INACTIVE khi đã có PrescriptionDetail tham chiếu', async () => {
    const { service, prisma } = makeService();
    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-ref',
      status: 'ACTIVE',
    });
    prisma.prescriptionDetail.count.mockResolvedValueOnce(3);

    const res = await service.remove('d-ref');
    expect(prisma.drugCatalogItem.update).toHaveBeenCalledWith({
      where: { id: 'd-ref' },
      data: { status: 'INACTIVE' },
    });
    expect(prisma.drugCatalogItem.delete).not.toHaveBeenCalled();
    expect(res).toEqual({
      id: 'd-ref',
      deleted: true,
      mode: 'SOFT_DELETED',
      status: 'INACTIVE',
      prescriptionReferenceCount: 3,
    });
  });

  it('remove xóa cứng khi không có PrescriptionDetail tham chiếu và trả 404 khi không tìm thấy', async () => {
    const { service, prisma } = makeService();
    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce(null);
    await expect(service.remove('missing')).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      errorCode: DrugCatalogErrorCode.DRUG_NOT_FOUND,
    });

    prisma.drugCatalogItem.findUnique.mockResolvedValueOnce({
      id: 'd-unused',
      status: 'ACTIVE',
    });
    prisma.prescriptionDetail.count.mockResolvedValueOnce(0);

    const res = await service.remove('d-unused');
    expect(prisma.drugCatalogItem.delete).toHaveBeenCalledWith({
      where: { id: 'd-unused' },
    });
    expect(prisma.drugCatalogItem.update).not.toHaveBeenCalled();
    expect(res).toEqual({
      id: 'd-unused',
      deleted: true,
      mode: 'HARD_DELETED',
      status: null,
      prescriptionReferenceCount: 0,
    });
  });

  it('AdminDrugCatalogController có route PATCH :id và DELETE :id', () => {
    expect(
      Reflect.getMetadata('path', AdminDrugCatalogController.prototype.update),
    ).toBe(':id');
    expect(
      Reflect.getMetadata('path', AdminDrugCatalogController.prototype.remove),
    ).toBe(':id');
  });
});
