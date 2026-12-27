const path = require("node:path");
const { ApiTokenService } = require("../services/apiTokenService");
const { ChartImageService } = require("../services/chartImageService");
const { DatabaseCommandService } = require("../services/databaseCommandService");
const { NativeFileDialogService } = require("../services/nativeFileDialogService");
const { TextToStructService } = require("../services/textToStructService");
const { BackupService } = require("../services/sqlite/backupService");
const { BrowseJobs } = require("../services/sqlite/browseJobs");
const { DataBrowserService } = require("../services/sqlite/dataBrowserService");
const { DatabaseDiscoveryService } = require("../services/sqlite/databaseDiscoveryService");
const { ImportService } = require("../services/sqlite/importService");
const { MediaTaggingService } = require("../services/sqlite/mediaTaggingService");
const { OverviewService } = require("../services/sqlite/overviewService");
const { QueryWorker } = require("../services/sqlite/queryWorker");
const { TableAdvisorJobs } = require("../services/sqlite/tableAdvisorJobs");
const { StructureService } = require("../services/sqlite/structureService");
const { TableDesignerService } = require("../services/sqlite/tableDesignerService");

function createServices({ appStateStore, connectionManager }) {
  const queryWorker = new QueryWorker({ connectionManager, appStateStore });
  const overviewService = new OverviewService({ connectionManager });
  const tableAdvisorJobs = new TableAdvisorJobs({ connectionManager, appStateStore });
  const browseJobs = new BrowseJobs({ connectionManager });

  return {
    appStateStore,
    connectionManager,
    queryWorker,
    sqlExecutor: queryWorker,
    apiTokenService: new ApiTokenService({ appStateStore }),
    backupService: new BackupService({
      connectionManager, appStateStore, queryWorker, readers: [overviewService, tableAdvisorJobs, browseJobs],
    }),
    browseJobs,
    chartImageService: new ChartImageService(path.join(appStateStore.stateDirectory, "public")),
    databaseCommandService: new DatabaseCommandService({ appStateStore }),
    databaseDiscoveryService: new DatabaseDiscoveryService({ connectionManager }),
    dataBrowserService: new DataBrowserService({ connectionManager }),
    exportService: queryWorker,
    importService: new ImportService({ connectionManager }),
    mediaTaggingService: new MediaTaggingService({ connectionManager, appStateStore }),
    nativeFileDialogService: new NativeFileDialogService(),
    overviewService,
    tableAdvisorJobs,
    structureService: new StructureService({ connectionManager, appStateStore }),
    tableDesignerService: new TableDesignerService({ connectionManager }),
    textToStructService: new TextToStructService(),
  };
}

module.exports = { createServices };
