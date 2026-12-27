const fs = require('fs');
const path = require('path');
function createStore(file) {
  const data = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { conversations: {}, optOut: {} };
  const save = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data));
    fs.renameSync(file + '.tmp', file);
  };
  return { data, save };
}
module.exports = { createStore };
