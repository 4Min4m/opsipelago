import { registerHttpProvider } from '../net';
import { registerPack } from '../registry';
import { vault } from '../vault/cli';
import '../pg/server';
import '../kafka/install';
import { kafkaCommands } from '../kafka/cli';
import { psql } from '../pg/psql';
import { pgBasebackup, pgCtl, pgCtlcluster } from '../pg/replication';
import { createdb, createuser, dropdb, pgDump, pgIsready, pgLsclusters, pgRestore } from '../pg/tools';
import { vaultProvider } from '../vault/http';
import { wireVaultWeb } from '../vault/web';
import { setupWeb } from '../pgadmin/setup';
import { wirePgadminWeb } from '../pgadmin/web';

registerPack('platform', [vault, psql, pgDump, pgRestore, createdb, dropdb, createuser, pgLsclusters, pgIsready, pgBasebackup, pgCtl, pgCtlcluster, setupWeb, ...kafkaCommands]);
registerHttpProvider(vaultProvider, 5);
wireVaultWeb();
wirePgadminWeb();
