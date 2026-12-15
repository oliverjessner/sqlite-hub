const path = require("node:path");
const { ApiTokenService } = require("../services/apiTokenService");
const { ChartImageService } = require("../services/chartImageService");
const { DatabaseCommandService } = require("../services/databaseCommandService");
const { NativeFileDialogService } = require("../services/nativeFileDialogService");
const { TextToStructService } = require("../services/textToStructService");
const { BackupService } = require("../services/sqlite/backupService");
const { DataBrowserService } = require("../services/sqlite/dataBrowserService");
const { DatabaseDiscoveryService } = require("../services/sqlite/databaseDiscoveryService");
const { ExportService } = require("../services/sqlite/exportService");
const { ImportService } = require("../services/sqlite/importService");
const { MediaTaggingService } = require("../services/sqlite/mediaTaggingService");
const { OverviewService } = require("../services/sqlite/overviewService");
const { SqlExecutor } = require("../services/sqlite/sqlExecutor");
const { StructureService } = require("../services/sqlite/structureService");
const { TableDesignerService } = require("../services/sqlite/tableDesignerService");

function createServices({ appStateStore, connectionManager }) {
  const sqlExecutor = new SqlExecutor({ connectionManager, appStateStore });

  return {
    appStateStore,
    connectionManager,
    sqlExecutor,
    apiTokenService: new ApiTokenService({ appStateStore }),
    backupService: new BackupService({ connectionManager, appStateStore }),
    chartImageService: new ChartImageService(path.join(appStateStore.stateDirectory, "public")),
    databaseCommandService: new DatabaseCommandService({ appStateStore }),
    databaseDiscoveryService: new DatabaseDiscoveryService({ connectionManager }),
    dataBrowserService: new DataBrowserService({ connectionManager }),
    exportService: new ExportService({ appStateStore, connectionManager, sqlExecutor }),
    importService: new ImportService({ connectionManager }),
    mediaTaggingService: new MediaTaggingService({ connectionManager, appStateStore }),
    nativeFileDialogService: new NativeFileDialogService(),
    overviewService: new OverviewService({ connectionManager }),
    structureService: new StructureService({ connectionManager, appStateStore }),
    tableDesignerService: new TableDesignerService({ connectionManager }),
    textToStructService: new TextToStructService(),
  };
}

module.exports = { createServices };
