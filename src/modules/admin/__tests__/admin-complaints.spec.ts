import { AdminService } from '../admin.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import type { IAuthService } from '../../auth/services/interfaces/auth.service.interface';

describe('AdminService.complaints – sort & search', () => {
  const findMany = jest.fn();
  const count = jest.fn();
  let service: AdminService;

  beforeEach(() => {
    findMany.mockReset().mockResolvedValue([]);
    count.mockReset().mockResolvedValue(0);
    const db = {
      complaint: { findMany, count },
    } as unknown as PrismaService;
    service = new AdminService(db, {} as IAuthService);
  });

  it.each([
    ['newest', [{ createdAt: 'desc' }, { id: 'asc' }]],
    ['oldest', [{ createdAt: 'asc' }, { id: 'asc' }]],
    ['code_asc', [{ complaintCode: 'asc' }, { createdAt: 'desc' }]],
    ['code_desc', [{ complaintCode: 'desc' }, { createdAt: 'desc' }]],
    ['status', [{ status: 'asc' }, { createdAt: 'desc' }]],
  ] as const)('sort=%s áp dụng đúng orderBy', async (sort, expectedOrderBy) => {
    await service.complaints({ page: 1, limit: 20, sort });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: expectedOrderBy,
        select: expect.objectContaining({ encounterId: true }),
      }),
    );
  });

  it('lọc theo từ khóa q trên mã CP-... hoặc tên gia đình', async () => {
    await service.complaints({ page: 1, limit: 20, q: 'NGUYENVANA' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { complaintCode: { contains: 'NGUYENVANA', mode: 'insensitive' } },
          ]),
        }),
      }),
    );
  });
});
