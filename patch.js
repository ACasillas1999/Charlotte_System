const fs = require('fs');
const path = require('path');

const targetPath = path.join(__dirname, 'frontend/src/App.jsx');
let content = fs.readFileSync(targetPath, 'utf8');

content = content.replace(
  /\{\/\*\s*Rendimiento\s*\(CPU\s*\/\s*RAM\)\s*\*\/\}\s*\{\(data\.rawCpu\s*!=\s*null\s*\|\|\s*data\.rawRam\s*!=\s*null\)\s*&&\s*\(/,
  "{/* Rendimiento (CPU / RAM / Disco) */}\n      {(data.rawCpu != null || data.rawRam != null || data.rawDisk != null) && ("
);

content = content.replace(
  /\{data\.rawRam\s*!=\s*null\s*&&\s*\([\s\S]*?\{`RAM:\s*\$\{data\.rawRam\}%`\}[\s\S]*?\{`\$\{data\.rawRam\}%`\}[\s\S]*?<\/div>\s*\)\}/,
  "{data.rawRam != null && (\n            <div style={{ height: '3px', background: '#334155', borderRadius: '2px', marginBottom: data.rawDisk != null ? '3px' : '0', position: 'relative' }} title={`RAM: ${data.rawRam}%`}>\n              <div style={{ height: '100%', width: `${data.rawRam}%`, background: data.rawRam > 85 ? '#ef4444' : '#3b82f6', transition: 'width 0.5s' }} />\n            </div>\n          )}\n          {data.rawDisk != null && (\n            <div style={{ height: '3px', background: '#334155', borderRadius: '2px', position: 'relative' }} title={`Disco C:: ${data.rawDisk}%`}>\n              <div style={{ height: '100%', width: `${data.rawDisk}%`, background: data.rawDisk > 90 ? '#ef4444' : '#f59e0b', transition: 'width 0.5s' }} />\n            </div>\n          )}"
);

content = content.replace(
  /\{\(selectedNode\.data\.rawCpu\s*!=\s*null\s*\|\|\s*selectedNode\.data\.rawRam\s*!=\s*null\)\s*&&\s*\([\s\S]*?gridTemplateColumns:\s*'1fr\s*1fr'/,
  "{(selectedNode.data.rawCpu != null || selectedNode.data.rawRam != null || selectedNode.data.rawDisk != null) && (\n                <div style={{ gridColumn: '1 / -1', marginTop: '5px', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.2)' }}>\n                  <h4 style={{ margin: '0 0 10px 0', fontSize: '13px' }}>Rendimiento del Sistema</h4>\n                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))'"
);

content = content.replace(
  /<div>\s*<div\s*style=\{\{display:\s*'flex'[\s\S]*?Uso\s*RAM[\s\S]*?\{`\$\{selectedNode\.data\.rawRam\}%`\}[\s\S]*?<\/div>[\s\S]*?<\/div>/,
  "{selectedNode.data.rawRam != null && (\n                      <div>\n                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>\n                          <span>Uso RAM</span> <span>{selectedNode.data.rawRam}%</span>\n                        </div>\n                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>\n                          <div style={{ height: '100%', width: `${selectedNode.data.rawRam}%`, background: selectedNode.data.rawRam > 85 ? '#ef4444' : '#3b82f6' }} />\n                        </div>\n                      </div>\n                    )}\n                    {selectedNode.data.rawDisk != null && (\n                      <div>\n                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>\n                          <span>Uso Disco C:</span> <span>{selectedNode.data.rawDisk}%</span>\n                        </div>\n                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>\n                          <div style={{ height: '100%', width: `${selectedNode.data.rawDisk}%`, background: selectedNode.data.rawDisk > 90 ? '#ef4444' : '#f59e0b' }} />\n                        </div>\n                      </div>\n                    )}"
);

content = content.replace(
  /<div>\s*<div\s*style=\{\{\s*display:\s*'flex'[\s\S]*?Carga\s*CPU[\s\S]*?\{`\$\{selectedNode\.data\.rawCpu\}%`\}[\s\S]*?<\/div>\s*<\/div>/,
  "{selectedNode.data.rawCpu != null && (\n                      <div>\n                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>\n                          <span>Carga CPU</span> <span>{selectedNode.data.rawCpu}%</span>\n                        </div>\n                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>\n                          <div style={{ height: '100%', width: `${selectedNode.data.rawCpu}%`, background: selectedNode.data.rawCpu > 80 ? '#ef4444' : '#10b981' }} />\n                        </div>\n                      </div>\n                    )}"
);

fs.writeFileSync(targetPath, content, 'utf8');
console.log('Patch complete.');
