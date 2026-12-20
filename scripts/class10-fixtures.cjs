const cohort = [
  ['Anika Shrestha', 'Sunita Shrestha'], ['Aarav Thapa', 'Ramesh Thapa'], ['Bina Gurung', 'Mina Gurung'],
  ['Kiran Tamang', 'Bishnu Tamang'], ['Mira Karki', 'Saraswati Karki'], ['Aakash Adhikari', 'Prakash Adhikari'],
  ['Nisha Rai', 'Sabina Rai'], ['Prabin Magar', 'Man Bahadur Magar'], ['Rupa Basnet', 'Kamala Basnet'],
  ['Sagar Poudel', 'Hari Prasad Poudel'], ['Samira Lama', 'Dawa Lama'], ['Saanvi Shah', 'Sunil Shah'],
  ['Sita Bhandari', 'Geeta Bhandari'], ['Sujan KC', 'Rajendra KC'], ['Tara Joshi', 'Laxmi Joshi'],
  ['Usha Khadka', 'Indira Khadka'], ['Barun Maharjan', 'Suresh Maharjan'], ['Yuna Sherpa', 'Dolma Sherpa'],
  ['Rajan Neupane', 'Krishna Neupane'], ['Dipika Rawal', 'Bindu Rawal'],
]

const class10Records = cohort.map(([studentName, guardianNames], index) => ({
  schoolScope: 'Seti Valley Academy',
  studentId: String(12001 + index).padStart(6, '0'),
  source: 'School records · fictional cohort',
  academicYear: '2024',
  fields: {
    studentName,
    dateOfBirth: index === 0 ? '2009-01-12'
      : `2009-${String((index % 12) + 1).padStart(2, '0')}-${String(3 + index).padStart(2, '0')}`,
    dateCalendar: 'AD',
    guardianNames,
    symbolNumber: `040${String(8201 + index)}A`,
  },
}))

const typingErrors = {
  '012001': { dateOfBirth: '2009-01-21' },
  '012006': { studentFullName: 'Akash Adhikari' },
  '012012': { studentFullName: 'Saanvi Sha' },
  '012018': { guardianNames: 'Dolma Serpa' },
}

const grade12Rows = class10Records.map(({ studentId, schoolScope, fields }) => ({
  studentId, studentFullName: fields.studentName,
  schoolName: schoolScope, grade: '12', academicYear: '2026',
  symbolNumber: fields.symbolNumber,
  nepaliName: '', previousSchool: '', dateOfBirth: fields.dateOfBirth,
  dateCalendar: fields.dateCalendar, guardianNames: fields.guardianNames,
  ...typingErrors[studentId],
}))

module.exports = { class10Records, grade12Rows }
