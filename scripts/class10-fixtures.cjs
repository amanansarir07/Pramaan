const cohort = [
  ['Anika Shrestha', 'Sunita Shrestha'], ['Aarav Thapa', 'Ramesh Thapa'], ['Bina Gurung', 'Mina Gurung'],
  ['Kiran Tamang', 'Bishnu Tamang'], ['Mira Karki', 'Saraswati Karki'], ['Nabin Adhikari', 'Prakash Adhikari'],
  ['Nisha Rai', 'Sabina Rai'], ['Prabin Magar', 'Man Bahadur Magar'], ['Rupa Basnet', 'Kamala Basnet'],
  ['Sagar Poudel', 'Hari Prasad Poudel'], ['Samira Lama', 'Dawa Lama'], ['Sanjay Chaudhary', 'Sita Chaudhary'],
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
    dateOfBirth: index === 0 ? '2067-01-01'
      : `2009-${String((index % 12) + 1).padStart(2, '0')}-${String(3 + index).padStart(2, '0')}`,
    dateCalendar: index === 0 ? 'BS' : 'AD',
    guardianNames,
    symbolNumber: `040${String(8201 + index)}A`,
  },
}))

const grade12Rows = class10Records.map(({ studentId, schoolScope, fields }) => ({
  studentId, studentFullName: studentId === '012006' ? 'Navin Adhikari' : fields.studentName,
  schoolName: schoolScope, grade: '12', academicYear: '2026',
  symbolNumber: studentId === '012012' ? '0408292A' : fields.symbolNumber,
  nepaliName: '', previousSchool: '', dateOfBirth: studentId === '012001' ? '2010-04-15' : fields.dateOfBirth,
  dateCalendar: 'AD', guardianNames: studentId === '012018' ? 'Maya Sherpa' : fields.guardianNames,
}))

module.exports = { class10Records, grade12Rows }
