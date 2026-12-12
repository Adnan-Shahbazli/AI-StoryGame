const fs = require('fs');

let s = fs.readFileSync('src/App.jsx', 'utf8');

// Убираем лишние обратные слэши перед кавычками и знаком доллара
s = s.split('\\`').join('`');
s = s.split('\\$').join('$');
s = s.split('\\u-').join('u-');

// На случай если файл обрезан или сбита кодировка, проверяем и сохраняем в UTF-8
fs.writeFileSync('src/App.jsx', s, 'utf8');
console.log('DONE! Length:', s.length);