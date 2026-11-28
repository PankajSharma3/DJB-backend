const Service = require('./service.model');
const Vehicle = require('../vehicles/vehicle.model');
const Customer = require('../customers/customer.model');
const Product = require('../products/product.model');
const { logAudit } = require('../utils/audit');
const mongoose = require('mongoose');

const getJobCards = async (req, res) => {
  try {
    const jobCards = await Service.find()
      .populate({ path: 'vehicle', populate: [{ path: 'product' }, { path: 'customer' }] })
      .populate('customer')
      .populate('partsUsed.product')
      .populate('invoice')
      .sort({ createdAt: -1 });

    const syncedCards = jobCards.map(jc => {
      const jcObj = jc.toObject();
      jcObj.customerName = jc.customer?.name || jc.customerName || jc.vehicle?.customer?.name || 'Walk-in Customer';
      jcObj.customerPhone = jc.customer?.phone || jc.customerPhone || jc.vehicle?.customer?.phone || '';
      jcObj.customerAddress = jc.customer?.address || jc.customerAddress || jc.vehicle?.customer?.address || '';
      jcObj.chassisNo = jc.vehicle?.chassisNo || jc.chassisNo || 'N/A';
      jcObj.vehicleModel = jc.vehicle?.product?.name || jc.vehicleModel || 'EV Vehicle';
      jcObj.vehicleColor = jc.vehicle?.color || jc.vehicleColor || '';
      if (jc.invoice) {
        jcObj.paymentStatus = jc.invoice.paymentStatus === 'Paid' ? 'Paid' : 'Pending';
      }
      return jcObj;
    });

    res.json(syncedCards);
  } catch (error) {
    console.error('getJobCards error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

const getJobCardById = async (req, res) => {
  try {
    const jobCard = await Service.findById(req.params.id)
      .populate({ path: 'vehicle', populate: [{ path: 'product' }, { path: 'customer' }] })
      .populate('customer')
      .populate('partsUsed.product')
      .populate('invoice');
    if (!jobCard) {
      return res.status(404).json({ message: 'Job Card not found' });
    }
    const jcObj = jobCard.toObject();
    jcObj.customerName = jobCard.customer?.name || jobCard.customerName || jobCard.vehicle?.customer?.name || 'Walk-in Customer';
    jcObj.customerPhone = jobCard.customer?.phone || jobCard.customerPhone || jobCard.vehicle?.customer?.phone || '';
    jcObj.customerAddress = jobCard.customer?.address || jobCard.customerAddress || jobCard.vehicle?.customer?.address || '';
    jcObj.chassisNo = jobCard.vehicle?.chassisNo || jobCard.chassisNo || 'N/A';
    jcObj.vehicleModel = jobCard.vehicle?.product?.name || jobCard.vehicleModel || 'EV Vehicle';
    jcObj.vehicleColor = jobCard.vehicle?.color || jobCard.vehicleColor || '';
    if (jobCard.invoice) {
      jcObj.paymentStatus = jobCard.invoice.paymentStatus === 'Paid' ? 'Paid' : 'Pending';
    }
    res.json(jcObj);
  } catch (error) {
    console.error('getJobCardById error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

const createJobCard = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { 
      vehicle, 
      isCustomVehicle, 
      chassisNo, 
      vehicleModel, 
      vehicleColor, 
      customer, 
      customerName, 
      customerPhone, 
      customerAddress, 
      complaint, 
      technician 
    } = req.body;
    
    if (!complaint || !complaint.trim()) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Customer complaint description is required' });
    }

    // 1. Resolve Customer
    let customerDoc = null;
    let customerId = null;
    let finalCustName = (customerName || '').trim();
    let finalCustPhone = (customerPhone || '').trim();
    let finalCustAddress = (customerAddress || '').trim();

    if (customer && mongoose.Types.ObjectId.isValid(customer)) {
      customerDoc = await Customer.findById(customer).session(session);
    }

    if (customerDoc) {
      customerId = customerDoc._id;
      finalCustName = customerDoc.name;
      finalCustPhone = customerDoc.phone;
      finalCustAddress = customerDoc.address || '';
    } else if (finalCustName) {
      // Find or create walk-in customer record
      if (finalCustPhone) {
        customerDoc = await Customer.findOne({ phone: finalCustPhone }).session(session);
      }
      if (!customerDoc) {
        customerDoc = new Customer({
          name: finalCustName,
          phone: finalCustPhone || '0000000000',
          address: finalCustAddress || 'Walk-in Service Customer'
        });
        await customerDoc.save({ session });
      }
      customerId = customerDoc._id;
      finalCustName = customerDoc.name;
      finalCustPhone = customerDoc.phone;
      finalCustAddress = customerDoc.address;
    } else {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Customer name or selection is required' });
    }

    // 2. Resolve Vehicle (Sold Vehicle from dealership OR Custom vehicle)
    const isCustom = Boolean(isCustomVehicle || vehicle === 'CUSTOM' || !vehicle);
    let vehicleId = null;
    let finalChassisNo = '';
    let finalVehicleModel = '';
    let finalVehicleColor = '';

    if (!isCustom && vehicle && mongoose.Types.ObjectId.isValid(vehicle)) {
      const vehicleDoc = await Vehicle.findById(vehicle).populate('product').session(session);
      if (!vehicleDoc) {
        await session.abortTransaction();
        session.endSession();
        return res.status(404).json({ message: 'Selected vehicle unit not found' });
      }
      vehicleId = vehicleDoc._id;
      finalChassisNo = vehicleDoc.chassisNo;
      finalVehicleModel = vehicleDoc.product?.name || 'EV Scooter';
      finalVehicleColor = vehicleDoc.color || 'Standard';

      // Mark vehicle status as SERVICE
      vehicleDoc.status = 'SERVICE';
      await vehicleDoc.save({ session });
    } else {
      finalChassisNo = (chassisNo || '').trim().toUpperCase();
      if (!finalChassisNo) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ message: 'Please provide a valid chassis number' });
      }
      finalVehicleModel = (vehicleModel || 'Custom EV Unit').trim();
      finalVehicleColor = (vehicleColor || 'Standard').trim();
    }

    const jobCardNo = 'JC-' + Date.now();
    const serviceRecord = new Service({
      jobCardNo,
      date: new Date(),
      vehicle: vehicleId,
      isCustomVehicle: isCustom,
      chassisNo: finalChassisNo,
      vehicleModel: finalVehicleModel,
      vehicleColor: finalVehicleColor,
      customer: customerId,
      customerName: finalCustName,
      customerPhone: finalCustPhone,
      customerAddress: finalCustAddress,
      complaint: complaint.trim(),
      technician: (technician || '').trim(),
      partsUsed: [],
      labourCharges: 0,
      partsTotal: 0,
      gstAmount: 0,
      totalAmount: 0,
      status: 'Pending'
    });

    await serviceRecord.save({ session });

    await session.commitTransaction();
    session.endSession();

    await logAudit({
      user: req.user?.email || 'system',
      action: 'CREATE',
      entity: 'Service',
      entityId: serviceRecord._id.toString(),
      details: `Opened service job card: ${jobCardNo} for customer ${finalCustName}, chassis: ${finalChassisNo}`,
      afterData: serviceRecord.toObject()
    });

    res.status(201).json(serviceRecord);
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error('createJobCard error:', error);
    res.status(500).json({ message: error.message || 'Server error' });
  }
};

const updateJobCard = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { 
      inspectionNotes, 
      technician, 
      partsUsed, 
      labourCharges, 
      status, 
      customer, 
      customerName,
      customerPhone,
      customerAddress,
      vehicle, 
      isCustomVehicle,
      chassisNo,
      vehicleModel,
      vehicleColor,
      complaint, 
      paymentStatus 
    } = req.body;
    
    const serviceRecord = await Service.findById(req.params.id).session(session);
    if (!serviceRecord) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Job Card not found' });
    }

    const oldData = serviceRecord.toObject();

    // Customer update
    if (customer !== undefined && customer && customer !== serviceRecord.customer?.toString()) {
      const customerDoc = await Customer.findById(customer).session(session);
      if (customerDoc) {
        serviceRecord.customer = customerDoc._id;
        serviceRecord.customerName = customerDoc.name;
        serviceRecord.customerPhone = customerDoc.phone;
        serviceRecord.customerAddress = customerDoc.address || '';
      }
    }
    if (customerName) serviceRecord.customerName = customerName.trim();
    if (customerPhone) serviceRecord.customerPhone = customerPhone.trim();
    if (customerAddress) serviceRecord.customerAddress = customerAddress.trim();

    // Vehicle update
    if (isCustomVehicle !== undefined) {
      serviceRecord.isCustomVehicle = Boolean(isCustomVehicle);
    }
    if (chassisNo) serviceRecord.chassisNo = chassisNo.trim().toUpperCase();
    if (vehicleModel) serviceRecord.vehicleModel = vehicleModel.trim();
    if (vehicleColor) serviceRecord.vehicleColor = vehicleColor.trim();

    if (vehicle !== undefined && !serviceRecord.isCustomVehicle && vehicle !== serviceRecord.vehicle?.toString()) {
      if (serviceRecord.vehicle) {
        const oldVehicle = await Vehicle.findById(serviceRecord.vehicle).session(session);
        if (oldVehicle && oldVehicle.status === 'SERVICE') {
          oldVehicle.status = oldVehicle.customer ? 'SOLD' : 'AVAILABLE';
          await oldVehicle.save({ session });
        }
      }
      if (vehicle && mongoose.Types.ObjectId.isValid(vehicle)) {
        const newVehicle = await Vehicle.findById(vehicle).populate('product').session(session);
        if (newVehicle) {
          newVehicle.status = 'SERVICE';
          await newVehicle.save({ session });
          serviceRecord.vehicle = newVehicle._id;
          serviceRecord.chassisNo = newVehicle.chassisNo;
          serviceRecord.vehicleModel = newVehicle.product?.name || 'EV Scooter';
          serviceRecord.vehicleColor = newVehicle.color || 'Standard';
        }
      }
    }

    if (complaint !== undefined) serviceRecord.complaint = complaint;
    if (inspectionNotes !== undefined) serviceRecord.inspectionNotes = inspectionNotes;
    if (technician !== undefined) serviceRecord.technician = technician;
    
    if (status !== undefined) {
      serviceRecord.status = status;
      if (status === 'Completed' || status === 'Delivered') {
        serviceRecord.completedDate = new Date();
        
        // Revert vehicle back to SOLD (or AVAILABLE if unsold)
        if (serviceRecord.vehicle) {
          const vehicleDoc = await Vehicle.findById(serviceRecord.vehicle).session(session);
          if (vehicleDoc && vehicleDoc.status === 'SERVICE') {
            vehicleDoc.status = vehicleDoc.customer ? 'SOLD' : 'AVAILABLE';
            await vehicleDoc.save({ session });
          }
        }
      }
    }

    if (paymentStatus !== undefined && paymentStatus !== serviceRecord.paymentStatus) {
      serviceRecord.paymentStatus = paymentStatus;
      if (paymentStatus === 'Paid' && serviceRecord.invoice) {
        const Invoice = require('../invoices/invoice.model');
        const invoiceDoc = await Invoice.findById(serviceRecord.invoice).session(session);
        if (invoiceDoc && invoiceDoc.paymentStatus !== 'Paid') {
          const oldOutstanding = invoiceDoc.outstandingAmount;
          invoiceDoc.paymentStatus = 'Paid';
          invoiceDoc.outstandingAmount = 0;
          await invoiceDoc.save({ session });
          
          const customerDoc = await Customer.findById(serviceRecord.customer).session(session);
          if (customerDoc) {
            customerDoc.balance -= oldOutstanding;
            await customerDoc.save({ session });
          }
        }
      }
    }

    let partsTotal = 0;
    let partsGstAmount = 0;
    const preparedParts = [];

    if (partsUsed !== undefined) {
      if (partsUsed.length > 0) {
        for (const item of partsUsed) {
          const productDoc = await Product.findById(item.product).session(session);
          if (!productDoc) {
            await session.abortTransaction();
            session.endSession();
            return res.status(404).json({ message: `Part product ${item.product} not found` });
          }

          const qty = Number(item.quantity || 1);
          const price = Number(item.unitPrice || productDoc.sellingPrice);
          const gstRate = Number(item.gstRate || productDoc.gstRate || 18);

          const partSubtotal = qty * price;
          const partGst = partSubtotal * (gstRate / 100);
          const partTotal = partSubtotal + partGst;

          partsTotal += partSubtotal;
          partsGstAmount += partGst;

          preparedParts.push({
            product: item.product,
            quantity: qty,
            unitPrice: price,
            gstRate,
            gstAmount: partGst,
            total: partTotal
          });
        }
        serviceRecord.partsUsed = preparedParts;
        serviceRecord.partsTotal = partsTotal;
      } else {
        serviceRecord.partsUsed = [];
        serviceRecord.partsTotal = 0;
      }
    }

    if (labourCharges !== undefined) {
      serviceRecord.labourCharges = Number(labourCharges);
    }

    // Calculations
    const labourVal = serviceRecord.labourCharges;
    const labourGst = labourVal * 0.18; // 18% standard GST on labor charges
    
    serviceRecord.gstAmount = partsGstAmount + labourGst;
    serviceRecord.totalAmount = Math.round(serviceRecord.partsTotal + partsGstAmount + labourVal + labourGst);

    await serviceRecord.save({ session });
    await session.commitTransaction();
    session.endSession();

    await logAudit({
      user: req.user.email,
      action: 'UPDATE',
      entity: 'Service',
      entityId: serviceRecord._id.toString(),
      details: `Updated job card ${serviceRecord.jobCardNo}. Status: ${serviceRecord.status}. Total bill: ${serviceRecord.totalAmount}`,
      beforeData: oldData,
      afterData: serviceRecord.toObject()
    });

    res.json(serviceRecord);
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error('updateJobCard error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

const deleteJobCard = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const serviceRecord = await Service.findById(req.params.id).session(session);
    if (!serviceRecord) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Job Card not found' });
    }

    // Revert vehicle status back to AVAILABLE if it was in SERVICE
    if (serviceRecord.vehicle) {
      const vehicleDoc = await Vehicle.findById(serviceRecord.vehicle).session(session);
      if (vehicleDoc && vehicleDoc.status === 'SERVICE') {
        vehicleDoc.status = 'AVAILABLE';
        await vehicleDoc.save({ session });
      }
    }

    // If there's an associated invoice, delete it as well to maintain ledger consistency
    if (serviceRecord.invoice) {
      const Invoice = require('../invoices/invoice.model');
      const invoiceDoc = await Invoice.findById(serviceRecord.invoice).session(session);
      if (invoiceDoc) {
        // Revert customer balance
        const Customer = require('../customers/customer.model');
        const customerDoc = await Customer.findById(invoiceDoc.customer).session(session);
        if (customerDoc) {
          customerDoc.balance = Math.max(0, customerDoc.balance - invoiceDoc.outstandingAmount);
          await customerDoc.save({ session });
        }
        await Invoice.deleteOne({ _id: serviceRecord.invoice }).session(session);
      }
    }

    await Service.deleteOne({ _id: req.params.id }).session(session);

    await session.commitTransaction();
    session.endSession();

    await logAudit({
      user: req.user.email,
      action: 'DELETE',
      entity: 'Service',
      entityId: req.params.id,
      details: `Deleted job card ${serviceRecord.jobCardNo} for customer`,
      beforeData: serviceRecord.toObject()
    });

    res.json({ message: 'Service Job Card deleted successfully' });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error('deleteJobCard error:', error);
    res.status(500).json({ message: error.message || 'Server error' });
  }
};

const generateInvoiceFromService = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const serviceRecord = await Service.findById(req.params.id)
      .populate('customer')
      .populate('vehicle')
      .populate('partsUsed.product')
      .session(session);
      
    if (!serviceRecord) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Job Card not found' });
    }
    
    if (serviceRecord.invoice) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invoice already generated for this service job card' });
    }
    
    const Customer = require('../customers/customer.model');
    const Invoice = require('../invoices/invoice.model');
    
    const customerDoc = await Customer.findById(serviceRecord.customer).session(session);
    if (!customerDoc) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Customer not found' });
    }
    
    // Check interstate vs intrastate GST split
    // Intra-state standard prefix '08' for Rajasthan.
    const placeOfSupply = customerDoc.gstin && customerDoc.gstin.startsWith('08') ? 'Rajasthan' : 'Out of State';
    const isInterState = placeOfSupply !== 'Rajasthan';
    
    let taxableAmount = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    let totalAmount = 0;
    
    const preparedItems = [];
    
    // Add spare parts
    for (const item of serviceRecord.partsUsed) {
      const productDoc = item.product; // populated
      const qty = Number(item.quantity || 1);
      const price = Number(item.unitPrice || productDoc.sellingPrice);
      const gstRate = Number(item.gstRate || productDoc.gstRate || 18);
      
      const itemTaxable = qty * price;
      const itemGst = itemTaxable * (gstRate / 100);
      const itemTotal = itemTaxable + itemGst;
      
      taxableAmount += itemTaxable;
      
      const cgstRate = isInterState ? 0 : gstRate / 2;
      const cgstVal = isInterState ? 0 : itemGst / 2;
      const sgstRate = isInterState ? 0 : gstRate / 2;
      const sgstVal = isInterState ? 0 : itemGst / 2;
      const igstRate = isInterState ? gstRate : 0;
      const igstVal = isInterState ? itemGst : 0;
      
      if (isInterState) {
        igstAmount += itemGst;
      } else {
        cgstAmount += itemGst / 2;
        sgstAmount += itemGst / 2;
      }
      
      totalAmount += itemTotal;
      
      preparedItems.push({
        product: productDoc._id,
        name: productDoc.name,
        price,
        quantity: qty,
        discount: 0,
        taxable: itemTaxable,
        cgstRate,
        cgstAmount: cgstVal,
        sgstRate,
        sgstAmount: sgstVal,
        igstRate,
        igstAmount: igstVal,
        total: itemTotal
      });
    }
    
    // Add labour charges if > 0
    if (serviceRecord.labourCharges > 0) {
      const labourVal = serviceRecord.labourCharges;
      const gstRate = 18; // 18% standard GST on labour
      const itemGst = labourVal * 0.18;
      const itemTotal = labourVal + itemGst;
      
      taxableAmount += labourVal;
      
      const cgstRate = isInterState ? 0 : gstRate / 2;
      const cgstVal = isInterState ? 0 : itemGst / 2;
      const sgstRate = isInterState ? 0 : gstRate / 2;
      const sgstVal = isInterState ? 0 : itemGst / 2;
      const igstRate = isInterState ? gstRate : 0;
      const igstVal = isInterState ? itemGst : 0;
      
      if (isInterState) {
        igstAmount += itemGst;
      } else {
        cgstAmount += itemGst / 2;
        sgstAmount += itemGst / 2;
      }
      
      totalAmount += itemTotal;
      
      preparedItems.push({
        product: null,
        name: 'Labour Charges',
        price: labourVal,
        quantity: 1,
        discount: 0,
        taxable: labourVal,
        cgstRate,
        cgstAmount: cgstVal,
        sgstRate,
        sgstAmount: sgstVal,
        igstRate,
        igstAmount: igstVal,
        total: itemTotal
      });
    }
    
    const finalTotal = Math.round(totalAmount);
    const roundOff = Number((finalTotal - totalAmount).toFixed(2));
    
    // Require generateNextInvoiceNumber function
    const { generateNextInvoiceNumber } = require('../invoices/invoice.controller');
    const invoiceNo = await generateNextInvoiceNumber();
    
    const chassisNo = serviceRecord.chassisNo || serviceRecord.vehicle?.chassisNo || '';
    const { paymentMethod = 'Cash', utrNo = '', paymentStatus = 'Paid' } = req.body || {};
    const isPaid = paymentStatus === 'Paid';
    const finalOutstanding = isPaid ? 0 : finalTotal;
    
    const invoice = new Invoice({
      invoiceNo,
      invoiceDate: new Date(),
      customer: serviceRecord.customer,
      serviceJob: serviceRecord._id,
      vehicleNo: chassisNo,
      buyerOrderNo: `SRV-${serviceRecord.jobCardNo}`,
      deliveryNote: 'Service & Maintenance Delivery',
      dispatchedThrough: 'Workshop Handover',
      termsOfDelivery: 'Workshop Handover',
      items: preparedItems,
      discountAmount: 0,
      taxableAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
      roundOff,
      totalAmount: finalTotal,
      outstandingAmount: finalOutstanding,
      paymentStatus: isPaid ? 'Paid' : 'Unpaid',
      paymentMethod: paymentMethod || 'Cash',
      utrNo: paymentMethod === 'Cash' ? '' : (utrNo || '').trim(),
      status: 'ACTIVE',
      placeOfSupply: isInterState ? 'Out of State' : 'Rajasthan'
    });
    
    await invoice.save({ session });
    
    // Link to service card, automatically complete service call and set payment status
    serviceRecord.invoice = invoice._id;
    serviceRecord.status = 'Completed';
    serviceRecord.paymentStatus = isPaid ? 'Paid' : 'Pending';
    serviceRecord.completedDate = new Date();

    // Revert vehicle back to SOLD (or AVAILABLE if unsold)
    if (serviceRecord.vehicle) {
      const vehicleDoc = await Vehicle.findById(serviceRecord.vehicle).session(session);
      if (vehicleDoc && vehicleDoc.status === 'SERVICE') {
        vehicleDoc.status = vehicleDoc.customer ? 'SOLD' : 'AVAILABLE';
        await vehicleDoc.save({ session });
      }
    }

    await serviceRecord.save({ session });
    
    // Update customer outstanding receivable balance
    customerDoc.balance += invoice.outstandingAmount;
    await customerDoc.save({ session });
    
    await session.commitTransaction();
    session.endSession();
    
    await logAudit({
      user: req.user.email,
      action: 'CREATE',
      entity: 'Invoice',
      entityId: invoice._id.toString(),
      details: `Generated service invoice: ${invoiceNo} for customer ${customerDoc.name}. Total: ${finalTotal}`,
      afterData: invoice.toObject()
    });
    
    res.status(201).json(invoice);
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error('generateInvoiceFromService error:', error);
    res.status(500).json({ message: error.message || 'Server error' });
  }
};

module.exports = {
  getJobCards,
  getJobCardById,
  createJobCard,
  updateJobCard,
  deleteJobCard,
  generateInvoiceFromService
};
