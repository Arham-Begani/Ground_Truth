-- Orders that were returned or refunded.
--
-- There is no standalone "refunds" table in the source system: return/refund
-- data lives as a return_date on individual order_items rows, joined back to
-- orders on order_id (confirmed via DataHub schema lookup). An order counts
-- as returned/refunded if any of its line items has a return_date, and the
-- reported date is the most recent return event on that order.

with orders as (

    select
        order_id,
        order_total
    from {{ source('order_entry', 'orders') }}

),

returned_items as (

    select
        order_id,
        try_cast(return_date as date) as return_date
    from {{ source('order_entry', 'order_items') }}
    where nullif(trim(return_date), '') is not null

),

orders_returned as (

    select
        order_id,
        max(return_date) as returned_at
    from returned_items
    group by order_id

)

select
    orders.order_id,
    orders.order_total,
    orders_returned.returned_at as returned_or_refunded_date
from orders
inner join orders_returned
    on orders.order_id = orders_returned.order_id

