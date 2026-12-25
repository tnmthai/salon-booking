/**
 * SQL condition: true when customers can really book this salon. It needs a
 * service, and an active staff member with working hours. Salons still being
 * set up used to be listed publicly and led customers to an empty page.
 *
 * @param {string} alias  alias of the salons table in the surrounding query
 */
function bookableSql(alias) {
  return `EXISTS (SELECT 1 FROM services sv WHERE sv.salon_id = ${alias}.id AND sv.active = true)
    AND EXISTS (
      SELECT 1 FROM staff stf JOIN working_hours wh ON wh.staff_id = stf.id AND wh.is_active = true
      WHERE stf.salon_id = ${alias}.id AND stf.active = true)`;
}

module.exports = { bookableSql };
