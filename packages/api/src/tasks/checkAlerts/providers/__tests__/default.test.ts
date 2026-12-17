import { ClickhouseClient } from '@/clickhouse';
import * as config from '@/config';
import { newId } from '@/db/ids';
import type { AlertConnection } from '@/tasks/checkAlerts/providers';
import DefaultAlertProvider from '@/tasks/checkAlerts/providers/default';

jest.mock('@/clickhouse', () => ({ ClickhouseClient: jest.fn() }));

describe('getClickHouseClient', () => {
  it('passes CHECK_ALERTS_MAX_OPEN_CONNECTIONS to the alert ClickHouse client', async () => {
    jest.replaceProperty(config, 'CHECK_ALERTS_MAX_OPEN_CONNECTIONS', 25);
    const id = newId();
    const connection: AlertConnection = {
      id,
      team: newId(),
      host: 'http://localhost:8123',
      username: 'default',
      password: '',
    };
    await new DefaultAlertProvider().getClickHouseClient(connection);
    expect(ClickhouseClient).toHaveBeenCalledWith(
      expect.objectContaining({ maxOpenConnections: 25 }),
    );
  });
});
