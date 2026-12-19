'use strict';

// File imports form a single lexical program. Resolve in postorder, retaining
// the source location of every line for tools and runtime diagnostics.
const path = require('node:path');
const fs = require('node:fs');
const {syntaxTree, LanguageError} = require('./tavi.cjs');
const inside = (root,file) => {
  const relative = path.relative(root,file);
  return relative !== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
};
function projectRoot(file) {
  const start = path.dirname(file);
  for(let dir=start;;dir=path.dirname(dir)) {
    if(fs.existsSync(path.join(dir,'tavi.json'))) return dir;
    if(path.dirname(dir)===dir) return start;
  }
}
function load(entry, {resolvePackage = require('./packages.cjs').resolvePackage} = {}) {
  const main = fs.realpathSync(entry);
  const root = projectRoot(main);
  const visiting = new Set(), done = new Set(), locations = [], lines = [];
  let size = 0;
  function visit(file,base) {
    if(done.has(file)) return;
    if(visiting.has(file)) throw new Error('Import cycle at '+file);
    if(visiting.size >= 32 || done.size + visiting.size >= 128) throw new Error('Too many imported modules.');
    visiting.add(file);
    const info = fs.statSync(file);
    if(!info.isFile() || info.size > 400000) throw new Error('Expected a bounded source file at '+file);
    const text = fs.readFileSync(file,'utf8').replace(/\r\n?/g,'\n');
    size += text.length + (file===main ? 0 : 1);
    if(size>100000) throw new LanguageError('Source exceeds 100,000 characters.',1,1);
    const body = text.split('\n');
    let header = true;
    for(const [i,line] of body.entries()) {
      if(/^\s*(#.*)?$/.test(line)) continue;
      const match = /^\s*import\s+(["'])([^"'\\\x00-\x1f]+)\1\s*;?\s*(?:#.*)?$/.exec(line);
      if(!match) { header=false; continue; }
      try {
        if(!header) throw new Error('Imports must come before declarations and expressions.');
        const name = match[2];
        if(/^\.\.?\//.test(name) && name.endsWith('.tavi')) {
          const child = fs.realpathSync(path.resolve(path.dirname(file),name));
          if(!inside(base,child)) throw new Error('Import outside the project root.');
          if(base===root && path.relative(root,child).split(path.sep).some(p=>p.toLowerCase()==='tavi_modules')) {
            throw new Error('Import an installed package by name so its lock can be verified.');
          }
          visit(child,base);
        } else if(resolvePackage && base===root && /^[a-z][a-z0-9-]{0,62}$/.test(name)) {
          const pkg=resolvePackage(root,name);
          visit(pkg.file,pkg.root);
        } else throw new Error('Expected a relative .tavi file or an installed package.');
      } catch(error) {
        if(error.file) throw error;
        throw Object.assign(new LanguageError(error.message,i+1,1),{file});
      }
      body[i]='';
    }
    for(const [i,line] of body.entries()) {
      lines.push(line);
      locations.push({file,line:i+1});
    }
    visiting.delete(file);
    done.add(file);
  }
  visit(main,root);
  const source=lines.join('\n');
  if(done.size>1) {
    try {
      for(const stmt of syntaxTree(source)) {
        if(locations[stmt.line-1]?.file!==main && !['fn','let'].includes(stmt.kind)) {
          throw new LanguageError('Imported files can only declare names.',stmt.line,stmt.column);
        }
      }
    } catch(error) {throw locate(error,locations);}
  }
  return {source,locations};
}
function locate(error,locations) {
  const origin=!error.file && locations?.[error.line-1];
  if(origin) Object.assign(error,origin);
  return error;
}
module.exports={load,locate,projectRoot,inside};
